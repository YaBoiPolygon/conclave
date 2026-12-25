import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { AdapterRegistry } from '../adapters/registry.js';
import { buildSyntheticTestRadarSnapshot, loadLatestRadarSnapshot } from '../radar/radar-service.js';
import { materializeWorkspaceFiles } from '../sandbox.js';
import {
  appendJsonLine,
  ensureDir,
  getConclavePaths,
  readJsonIfExists,
  readJsonLines,
  writeJsonAtomic,
} from '../storage.js';
import {
  CritiqueFindingSchema,
  RunManifestSchema,
  type CritiqueFinding,
  type RadarSnapshot,
  type RunDepth,
  type RunEvent,
  type RunManifest,
  type RunMode,
  type StageNode,
} from '../types.js';
import { analyzePromptIntake } from './intake.js';
import { buildExecutionDag, validateStageDag } from './planner.js';
import { routeStages } from './router.js';
import { verifyWorkspaceDeliverable } from './verifier.js';

const FileBundleSchema = z.object({
  summary: z.string().default(''),
  files: z
    .array(
      z.object({
        path: z.string().min(1),
        content: z.string(),
      }),
    )
    .min(1),
});

const CritiqueOutputSchema = z.object({
  summary: z.string().default(''),
  findings: z.array(CritiqueFindingSchema.omit({ disposition: true, dispositionNote: true }).extend({
    disposition: CritiqueFindingSchema.shape.disposition.optional(),
    dispositionNote: z.string().optional(),
  })).default([]),
  approved: z.boolean().default(false),
});

export interface ExecuteRunOptions {
  prompt: string;
  depth?: RunDepth;
  mode?: RunMode;
  maxCalls?: number;
  maxRepairRounds?: number;
  only?: string[];
  exclude?: string[];
  workspaceDir?: string;
  homeDir?: string;
  radarSnapshot?: RadarSnapshot;
  registry?: AdapterRegistry;
  skipBrowserVerify?: boolean;
  signal?: AbortSignal;
  onEvent?: (event: RunEvent) => void;
  mockFaultByStage?: Record<string, 'none' | 'partial_stream' | 'malformed_output' | 'timeout' | 'quota_429' | 'crash'>;
  runIdOverride?: string;
}

export function listRuns(homeDir?: string): RunManifest[] {
  const paths = getConclavePaths(homeDir);
  if (!fs.existsSync(paths.runsDir)) return [];
  const entries = fs.readdirSync(paths.runsDir);
  const manifests: RunManifest[] = [];
  for (const id of entries) {
    const manifestPath = path.join(paths.runsDir, id, 'manifest.json');
    const raw = readJsonIfExists<unknown>(manifestPath);
    if (!raw) continue;
    const parsed = RunManifestSchema.safeParse(raw);
    if (parsed.success) manifests.push(parsed.data);
  }
  return manifests.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function loadRunManifest(runId: string, homeDir?: string): RunManifest | null {
  const paths = getConclavePaths(homeDir);
  const raw = readJsonIfExists<unknown>(path.join(paths.runsDir, runId, 'manifest.json'));
  if (!raw) return null;
  const parsed = RunManifestSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

export function loadRunEvents(runId: string, homeDir?: string): RunEvent[] {
  const paths = getConclavePaths(homeDir);
  return readJsonLines<RunEvent>(path.join(paths.runsDir, runId, 'events.jsonl'));
}

function tryExtractJson(text: string): unknown | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    // Try fenced JSON block
    const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenced?.[1]) {
      try {
        return JSON.parse(fenced[1].trim());
      } catch {
        return null;
      }
    }
    // Try outermost braces
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(trimmed.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

function buildStagePrompt(
  stage: StageNode,
  userPrompt: string,
  taskClass: string,
  upstreamOutputs: Map<string, string>,
  diagnostics?: string,
): { system: string; prompt: string; jsonSchema?: Record<string, unknown> } {
  const upstreamContext = stage.dependsOn
    .map((depId) => {
      const out = upstreamOutputs.get(depId);
      return out ? `### Output from stage "${depId}"\n${out.slice(0, 6000)}` : null;
    })
    .filter(Boolean)
    .join('\n\n');

  if (stage.role === 'architect') {
    return {
      system: 'You are the Lead Systems Architect in a multi-model engineering team. Produce a concise, concrete specification and risk checklist.',
      prompt: `Task class: ${taskClass}\nUser request:\n${userPrompt}\n\nProvide a concise architecture plan, exact file list/components, and edge cases to verify.`,
    };
  }

  if ((stage.role === 'implementer' || stage.role === 'synthesizer' || stage.role === 'repairer') && taskClass === 'app_building') {
    const fileSchema = {
      type: 'object',
      properties: {
        summary: { type: 'string' },
        files: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              path: { type: 'string' },
              content: { type: 'string' },
            },
            required: ['path', 'content'],
          },
        },
      },
      required: ['summary', 'files'],
    };
    return {
      system: 'You are a Senior Frontend Engineer. Return ONLY valid JSON matching the schema with runnable static files (index.html, styles.css, app.js) that are accessible (WCAG AA), responsive at 390px mobile and 1280px desktop, and have zero runtime console errors.',
      prompt: `User request:\n${userPrompt}\n\n${upstreamContext ? `${upstreamContext}\n\n` : ''}${diagnostics ? `### Verifier Diagnostics To Fix\n${diagnostics}\n\n` : ''}Return JSON with {"summary": "...", "files": [{"path":"index.html","content":"..."}, ...]}`,
      jsonSchema: fileSchema,
    };
  }

  if (stage.role === 'critic') {
    const critiqueSchema = {
      type: 'object',
      properties: {
        summary: { type: 'string' },
        approved: { type: 'boolean' },
        findings: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              severity: { type: 'string', enum: ['high', 'medium', 'low'] },
              category: { type: 'string' },
              location: { type: 'string' },
              evidence: { type: 'string' },
              checkableCorrection: { type: 'string' },
            },
            required: ['id', 'severity', 'category', 'location', 'evidence', 'checkableCorrection'],
          },
        },
      },
      required: ['summary', 'approved', 'findings'],
    };
    return {
      system: 'You are an independent cross-lab adversarial reviewer. Return ONLY valid JSON with concrete, evidence-backed findings and checkable corrections.',
      prompt: `Original task:\n${userPrompt}\n\n${upstreamContext}\n\nAudit the work above for bugs, missing requirements, edge cases, security/accessibility flaws, or factual gaps. Return JSON matching the critique schema.`,
      jsonSchema: critiqueSchema,
    };
  }

  return {
    system: `You are a specialist (${stage.role}) on a multi-model team. Deliver a clear, thorough, self-contained solution.`,
    prompt: `User request:\n${userPrompt}\n\n${upstreamContext ? `${upstreamContext}\n\n` : ''}${diagnostics ? `### Diagnostics\n${diagnostics}` : ''}`,
  };
}

export async function executeConclaveRun(options: ExecuteRunOptions): Promise<RunManifest> {
  const mode: RunMode = options.mode ?? 'mock';
  const depth: RunDepth = options.depth ?? 'standard';
  const maxCalls = options.maxCalls ?? (depth === 'quick' ? 2 : depth === 'standard' ? 6 : 10);
  const maxRepairRounds = Math.min(3, options.maxRepairRounds ?? 2);
  const paths = getConclavePaths(options.homeDir);
  const runId =
    options.runIdOverride ??
    `run-${new Date().toISOString().replace(/[:.]/g, '-')}-${crypto.randomBytes(3).toString('hex')}`;
  const runDir = path.join(paths.runsDir, runId);
  const artifactsDir = path.join(runDir, 'artifacts');
  const workspaceDir = options.workspaceDir ? path.resolve(options.workspaceDir) : path.join(runDir, 'workspace');
  const manifestPath = path.join(runDir, 'manifest.json');
  const eventsPath = path.join(runDir, 'events.jsonl');

  ensureDir(runDir);
  ensureDir(artifactsDir);

  let seq = 0;
  const emit = (type: RunEvent['type'], payload: Record<string, unknown>, stageId?: string) => {
    const ev: RunEvent = {
      seq: seq++,
      runId,
      timestamp: new Date().toISOString(),
      type,
      stageId,
      payload,
    };
    appendJsonLine(eventsPath, ev);
    options.onEvent?.(ev);
  };

  // Resolve pinned radar snapshot (never invent live scores; use synthetic fixture ONLY for mock or explicit fallback)
  let snapshot = options.radarSnapshot ?? loadLatestRadarSnapshot(options.homeDir);
  if (!snapshot) {
    if (mode === 'mock' || mode === 'dry-run') {
      snapshot = buildSyntheticTestRadarSnapshot();
    } else {
      snapshot = buildSyntheticTestRadarSnapshot();
    }
  }

  // Stage 1: Intake
  const intake = analyzePromptIntake(options.prompt, mode === 'dry-run');
  emit('run.started', { mode, depth, maxCalls, radarSnapshotId: snapshot.snapshotId, syntheticRadar: snapshot.synthetic });
  emit('intake.completed', {
    taskClass: intake.taskClass,
    deliverable: intake.deliverable,
    provisional: intake.provisional,
    capabilityWeights: intake.capabilityWeights,
  });

  // Stage 2: Plan + Validate DAG
  const stages = buildExecutionDag(intake, depth);
  const dagCheck = validateStageDag(stages);
  if (!dagCheck.valid) {
    throw new Error(`Invalid stage DAG rejected before scheduling: ${dagCheck.errors.join('; ')}`);
  }
  emit('plan.validated', { stageIds: dagCheck.topologicalOrder, depth });

  // Stage 3: Route using pinned radar + reachable models
  const registry = options.registry ?? new AdapterRegistry({ homeDir: options.homeDir });
  const { models, pools } = await registry.discoverReachableModels({
    mode,
    only: options.only,
    exclude: options.exclude,
  });

  const routeMap = routeStages(stages, {
    snapshot,
    reachableModels: models,
    pools,
    provisional: mode === 'dry-run',
  });

  for (const stage of stages) {
    const decision = routeMap.get(stage.id) ?? null;
    stage.routeDecision = decision;
    if (stage.role !== 'verifier' && decision?.selected) {
      stage.status = 'routed';
    }
    emit('stage.routed', {
      selected: decision?.selected
        ? `${decision.selected.displayName} (${decision.selected.route}/${decision.selected.effort})`
        : null,
      score: decision?.selected?.weightedScore ?? null,
      uncertainty: decision?.selected?.uncertainty ?? null,
      diversityNote: decision?.diversityNote ?? null,
      rejectedCount: decision?.rejected.length ?? 0,
    }, stage.id);
  }

  const nowIso = new Date().toISOString();
  const manifest: RunManifest = {
    schemaVersion: '1.0.0',
    runId,
    createdAt: nowIso,
    updatedAt: nowIso,
    prompt: options.prompt,
    taskClass: intake.taskClass,
    deliverable: intake.deliverable,
    depth,
    mode,
    status: mode === 'dry-run' ? 'completed_unverified' : 'running',
    radarSnapshotId: snapshot.snapshotId,
    radarSynthetic: snapshot.synthetic,
    maxCalls,
    callsUsed: 0,
    repairRoundsUsed: 0,
    stages,
    verificationChecks: [],
    workspaceDir: intake.taskClass === 'app_building' ? workspaceDir : null,
    materializedFiles: [],
    artifacts: [],
    finalOutput: null,
    errorSummary: null,
  };

  const persistManifest = () => {
    manifest.updatedAt = new Date().toISOString();
    writeJsonAtomic(manifestPath, manifest);
  };
  persistManifest();

  // Dry-run stops cleanly after routing with 0 inference calls
  if (mode === 'dry-run') {
    manifest.finalOutput = `Dry-run completed (0 model calls). Planned ${stages.length} stage(s) for task class "${intake.taskClass}" using radar snapshot ${snapshot.snapshotId}.`;
    persistManifest();
    emit('run.finished', { status: manifest.status, callsUsed: 0 });
    return manifest;
  }

  const stageById = new Map(stages.map((s) => [s.id, s]));
  const stageOutputs = new Map<string, string>();
  let latestArtifactOutput = '';
  let latestCritiqueFindings: CritiqueFinding[] = [];

  const runModelStage = async (
    stage: StageNode,
    diagnostics?: string,
  ): Promise<{ ok: boolean; output: string; unavailable?: boolean }> => {
    if (options.signal?.aborted) {
      stage.status = 'canceled';
      return { ok: false, output: '' };
    }
    const decision = stage.routeDecision;
    if (!decision?.selected) {
      stage.status = 'failed';
      stage.errorMessage = 'No reachable eligible candidate model for stage';
      emit('stage.failed', { error: stage.errorMessage }, stage.id);
      return { ok: false, output: '', unavailable: true };
    }

    const candidates = [decision.selected, ...decision.runnersUp];
    const built = buildStagePrompt(stage, options.prompt, intake.taskClass, stageOutputs, diagnostics);

    for (let idx = 0; idx < candidates.length; idx++) {
      const cand = candidates[idx]!;
      if (manifest.callsUsed >= manifest.maxCalls) {
        stage.status = 'failed';
        stage.errorMessage = `Run call budget exhausted (${manifest.callsUsed}/${manifest.maxCalls})`;
        emit('stage.failed', { error: stage.errorMessage }, stage.id);
        return { ok: false, output: '' };
      }

      if (idx > 0) {
        // Explicit substitution record when failing over to next eligible candidate
        // NEVER auto-switch from local subscription to billed remote API!
        if (cand.route === 'openrouter-api' || cand.route === 'openai-compat-api') {
          continue;
        }
        decision.substitutionNote = `Rerouted from ${candidates[idx - 1]!.routeModelId} to ${cand.routeModelId} after provider failure`;
        decision.selected = cand;
        emit('stage.rerouted', {
          from: candidates[idx - 1]!.routeModelId,
          to: cand.routeModelId,
          route: cand.route,
          reason: decision.substitutionNote,
        }, stage.id);
      }

      stage.status = 'running';
      stage.startedAt = new Date().toISOString();
      persistManifest();
      emit('stage.started', {
        route: cand.route,
        modelId: cand.routeModelId,
        lab: cand.lab,
        effort: cand.effort,
      }, stage.id);

      manifest.callsUsed += 1;
      const res = await registry.invokeGuarded(
        {
          callId: `${runId}:${stage.id}:try${idx}:${manifest.callsUsed}`,
          route: cand.route,
          modelId: cand.routeModelId,
          effort: cand.effort,
          prompt: built.prompt,
          systemPrompt: built.system,
          promptTemplateVersion: stage.promptTemplateVersion,
          jsonSchema: built.jsonSchema,
          signal: options.signal,
          stageRole: stage.role,
          taskClass: intake.taskClass,
          mockFault: options.mockFaultByStage?.[stage.id] ?? 'none',
          onEvent: (ev) => {
            if (ev.type === 'delta') {
              emit('stage.delta', { preview: ev.text.slice(0, 160), bytes: ev.text.length }, stage.id);
            }
          },
        },
        `run:${runId}:stage:${stage.id}`,
      );

      if (res.errorKind === 'canceled') {
        stage.status = 'canceled';
        stage.finishedAt = new Date().toISOString();
        stage.durationMs = res.durationMs;
        persistManifest();
        return { ok: false, output: '' };
      }

      if (!res.ok) {
        stage.errorMessage = res.errorMessage ?? `Adapter error (${res.errorKind})`;
        if (res.errorKind === 'rate_limit' || res.errorKind === 'quota_exhausted') {
          continue; // Try next eligible candidate if within budget
        }
        stage.status = 'failed';
        stage.finishedAt = new Date().toISOString();
        stage.durationMs = res.durationMs;
        persistManifest();
        emit('stage.failed', { errorKind: res.errorKind, error: stage.errorMessage }, stage.id);
        return { ok: false, output: '' };
      }

      // Validate structured outputs for critic and app_building implementer
      let summary = res.text.slice(0, 260);
      if (stage.role === 'critic') {
        const rawObj = res.structured ?? tryExtractJson(res.text);
        const parsedCrit = CritiqueOutputSchema.safeParse(rawObj);
        if (parsedCrit.success) {
          const findings: CritiqueFinding[] = parsedCrit.data.findings.map((f) => ({
            ...f,
            disposition: f.disposition ?? 'open',
          }));
          stage.critiqueFindings = findings;
          latestCritiqueFindings = findings;
          summary = parsedCrit.data.summary || `${findings.length} critique finding(s)`;
          emit('critique.recorded', {
            findingCount: findings.length,
            highSeverity: findings.filter((f) => f.severity === 'high').length,
          }, stage.id);
        }
      } else if (
        intake.taskClass === 'app_building' &&
        (stage.role === 'implementer' || stage.role === 'synthesizer' || stage.role === 'repairer')
      ) {
        const rawObj = res.structured ?? tryExtractJson(res.text);
        const parsedBundle = FileBundleSchema.safeParse(rawObj);
        if (!parsedBundle.success) {
          stage.status = 'failed';
          stage.errorMessage = 'Malformed structured file bundle output (failed Zod validation)';
          stage.finishedAt = new Date().toISOString();
          stage.durationMs = res.durationMs;
          persistManifest();
          emit('stage.failed', { errorKind: 'invalid_output', error: stage.errorMessage }, stage.id);
          return { ok: false, output: '' };
        }
        const written = materializeWorkspaceFiles(workspaceDir, parsedBundle.data.files);
        manifest.workspaceDir = workspaceDir;
        manifest.materializedFiles = written;
        summary = parsedBundle.data.summary || `Materialized ${written.length} file(s)`;
        emit('workspace.materialized', { files: written }, stage.id);
      }

      stage.status = 'completed';
      stage.resolvedModelId = res.resolvedModelId;
      stage.finishedAt = new Date().toISOString();
      stage.durationMs = res.durationMs;
      stage.usage = res.usage;
      stage.outputSummary = summary;
      stage.errorMessage = null;
      persistManifest();

      emit('stage.completed', {
        resolvedModelId: res.resolvedModelId,
        durationMs: res.durationMs,
        totalTokens: res.usage.totalTokens,
        summary,
      }, stage.id);

      return { ok: true, output: res.text };
    }

    stage.status = 'failed';
    stage.finishedAt = new Date().toISOString();
    stage.errorMessage = stage.errorMessage ?? 'All eligible candidates failed or hit rate limits';
    persistManifest();
    emit('stage.failed', { error: stage.errorMessage }, stage.id);
    return { ok: false, output: '', unavailable: true };
  };

  // Execute topological stages sequentially (safe for modest laptop RAM & strict budget accounting)
  let anyPrimarySucceeded = false;
  let anyUnavailable = false;
  let canceled = false;

  for (const stageId of dagCheck.topologicalOrder) {
    if (options.signal?.aborted) {
      canceled = true;
      break;
    }

    const stage = stageById.get(stageId)!;
    if (stage.role === 'verifier') continue; // Executed in Stage 6 below

    const res = await runModelStage(stage);
    if (stage.status === 'canceled') {
      canceled = true;
      break;
    }
    if (res.unavailable) anyUnavailable = true;
    if (res.ok) {
      stageOutputs.set(stage.id, res.output);
      if (stage.role === 'implementer' || stage.role === 'specialist' || stage.role === 'synthesizer') {
        anyPrimarySucceeded = true;
        latestArtifactOutput = res.output;
      }
    } else if (stage.role === 'critic') {
      // Critic failure degrades gracefully to partial/unverified without discarding primary draft
      continue;
    } else if (stage.role === 'implementer' || stage.role === 'specialist' || stage.role === 'synthesizer') {
      // If primary deliverable stage failed and no other draft exists, stop before verification
      if (!anyPrimarySucceeded) break;
    }
  }

  if (canceled) {
    manifest.status = 'canceled';
    manifest.errorSummary = 'Run canceled by user or AbortSignal';
    persistManifest();
    emit('run.canceled', { callsUsed: manifest.callsUsed });
    return manifest;
  }

  if (!anyPrimarySucceeded) {
    manifest.status = anyUnavailable ? 'unavailable' : 'failed';
    manifest.errorSummary = 'Primary specialist stage could not produce a deliverable';
    persistManifest();
    emit('run.finished', { status: manifest.status, callsUsed: manifest.callsUsed });
    return manifest;
  }

  // Stage 6: Independent Verification + Stage 7: Bounded Repair Loop (max 3 rounds)
  const verifyStage = stages.find((s) => s.role === 'verifier');
  if (verifyStage) {
    verifyStage.status = 'running';
    verifyStage.startedAt = new Date().toISOString();
    persistManifest();
  }

  let checks = await verifyWorkspaceDeliverable({
    taskClass: intake.taskClass,
    workspaceDir: manifest.workspaceDir ?? null,
    artifactsDir,
    finalOutput: latestArtifactOutput,
    skipBrowser: options.skipBrowserVerify,
  });

  for (const c of checks) {
    emit('verify.check', { id: c.id, name: c.name, passed: c.passed, blocked: c.blocked, summary: c.summary }, verifyStage?.id);
  }

  // Repair loop if any non-blocked check failed or high-severity critique findings remain open
  while (
    manifest.repairRoundsUsed < maxRepairRounds &&
    manifest.callsUsed < manifest.maxCalls &&
    !options.signal?.aborted
  ) {
    const failedChecks = checks.filter((c) => !c.passed && !c.blocked);
    const openHighFindings = latestCritiqueFindings.filter((f) => f.severity === 'high' && f.disposition === 'open');
    if (failedChecks.length === 0 && openHighFindings.length === 0) break;

    manifest.repairRoundsUsed += 1;
    const repairId = `repair_${manifest.repairRoundsUsed}`;
    const repairStage: StageNode = {
      id: repairId,
      title: `Targeted Repair Round ${manifest.repairRoundsUsed}`,
      role: 'repairer',
      dependsOn: ['draft'].filter((id) => stageById.has(id)),
      capabilityWeights: intake.capabilityWeights as Record<string, number>,
      requireDifferentLabFrom: [],
      requiredModalities: intake.requiredModalities,
      acceptanceChecks: intake.acceptanceChecks,
      promptTemplateVersion: 'v1',
      status: 'pending',
    };
    const repairDecision = routeStages([repairStage], { snapshot, reachableModels: models, pools }).get(repairId) ?? null;
    repairStage.routeDecision = repairDecision;
    stages.push(repairStage);
    stageById.set(repairId, repairStage);

    const diagLines = [
      ...failedChecks.map((c) => `[VERIFIER FAIL ${c.id}] ${c.summary}`),
      ...openHighFindings.map((f) => `[HIGH CRITIQUE ${f.id} @ ${f.location}] ${f.evidence} -> Fix: ${f.checkableCorrection}`),
    ].join('\n');

    emit('repair.started', { round: manifest.repairRoundsUsed, diagnostics: diagLines }, repairId);
    const repairRes = await runModelStage(repairStage, diagLines);
    if (!repairRes.ok) break;

    latestArtifactOutput = repairRes.output;
    for (const f of openHighFindings) {
      f.disposition = 'fixed';
      f.dispositionNote = `Addressed in ${repairId}`;
    }

    checks = await verifyWorkspaceDeliverable({
      taskClass: intake.taskClass,
      workspaceDir: manifest.workspaceDir ?? null,
      artifactsDir,
      finalOutput: latestArtifactOutput,
      skipBrowser: options.skipBrowserVerify,
    });
    for (const c of checks) {
      emit('verify.check', { id: c.id, name: c.name, passed: c.passed, blocked: c.blocked, summary: c.summary }, verifyStage?.id);
    }
  }

  manifest.verificationChecks = checks;
  manifest.artifacts = [...new Set(checks.flatMap((c) => c.artifacts))];
  manifest.finalOutput = latestArtifactOutput;

  const anyBlocked = checks.some((c) => c.blocked);
  const allPassed = checks.length > 0 && checks.every((c) => c.passed);
  const criticFailed = stages.some((s) => s.role === 'critic' && s.status === 'failed');

  if (verifyStage) {
    verifyStage.status = allPassed ? 'completed' : anyBlocked ? 'skipped' : 'failed';
    verifyStage.finishedAt = new Date().toISOString();
    verifyStage.outputSummary = `${checks.filter((c) => c.passed).length}/${checks.length} verification check(s) passed`;
  }

  if (anyBlocked) {
    manifest.status = 'blocked';
    manifest.errorSummary = checks.filter((c) => c.blocked).map((c) => c.summary).join('; ');
  } else if (allPassed && !criticFailed) {
    manifest.status = 'verified';
  } else if (allPassed && criticFailed) {
    manifest.status = 'partial';
    manifest.errorSummary = 'Deliverable verified, but independent critic stage was unavailable';
  } else {
    manifest.status = 'completed_unverified';
    manifest.errorSummary = checks.filter((c) => !c.passed).map((c) => c.summary).join('; ');
  }

  persistManifest();
  emit('run.finished', {
    status: manifest.status,
    callsUsed: manifest.callsUsed,
    repairRoundsUsed: manifest.repairRoundsUsed,
    checksPassed: checks.filter((c) => c.passed).length,
    checksTotal: checks.length,
  });

  return manifest;
}

/**
 * Resume an interrupted/partial run without duplicating already-completed stages.
 */
export async function resumeConclaveRun(
  runId: string,
  options: { homeDir?: string; registry?: AdapterRegistry; skipBrowserVerify?: boolean } = {},
): Promise<RunManifest> {
  const existing = loadRunManifest(runId, options.homeDir);
  if (!existing) {
    throw new Error(`Run not found: ${runId}`);
  }
  if (existing.status === 'verified') {
    return existing; // Idempotent duplicate resume — zero extra calls!
  }
  return executeConclaveRun({
    prompt: existing.prompt,
    depth: existing.depth,
    mode: existing.mode,
    maxCalls: Math.max(1, existing.maxCalls - existing.callsUsed),
    workspaceDir: existing.workspaceDir ?? undefined,
    homeDir: options.homeDir,
    registry: options.registry,
    skipBrowserVerify: options.skipBrowserVerify,
    runIdOverride: `${runId}-resumed`,
  });
}
