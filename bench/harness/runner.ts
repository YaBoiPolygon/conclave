import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  AdapterRegistry,
  analyzePromptIntake,
  buildExecutionDag,
  buildSyntheticTestRadarSnapshot,
  loadLatestRadarSnapshot,
  readQuotaLedger,
  routeStages,
  type ReachableModel,
} from '../../packages/core/dist/index.js';
import { gradeTaskOutput } from './graders.js';
import { writeBenchmarkArtifacts } from './report.js';
import {
  aggregateSystemSummaries,
  computePairwiseVsTeam,
  type BenchSuiteManifest,
  type BenchTaskResult,
} from './stats.js';

interface TaskDefinition {
  id: string;
  version: string;
  title: string;
  taskClass: string;
  deliverable: string;
  expectedFile?: string;
  prompt: string;
}

const SYSTEM_LABELS: Record<string, string> = {
  b1_strongest: 'B1: Single Strongest (1-shot)',
  b2_alt_frontier: 'B2: Alt-Lab Frontier (1-shot)',
  b3_self_refine: 'B3: Matched Self-Refine (Single Lab)',
  conclave_team: 'Conclave Team (Cross-Lab + Verify)',
};

function getGitSha(): string {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
  } catch {
    return 'unknown';
  }
}

function loadTasks(tasksDir: string, filterIds?: string[]): Array<{ task: TaskDefinition; sha256: string }> {
  const files = fs
    .readdirSync(tasksDir)
    .filter((f) => f.endsWith('.json'))
    .sort();
  const list: Array<{ task: TaskDefinition; sha256: string }> = [];
  for (const f of files) {
    const raw = fs.readFileSync(path.join(tasksDir, f), 'utf8');
    const task = JSON.parse(raw) as TaskDefinition;
    if (filterIds && filterIds.length > 0 && !filterIds.includes(task.id)) continue;
    const sha256 = crypto.createHash('sha256').update(raw).digest('hex').slice(0, 16);
    list.push({ task, sha256 });
  }
  return list;
}

async function runSingleCall(
  registry: AdapterRegistry,
  model: ReachableModel,
  prompt: string,
  systemPrompt: string,
  callId: string,
  taskClass: string,
  stageRole: string,
) {
  return registry.invokeGuarded(
    {
      callId,
      route: model.route,
      modelId: model.routeModelId,
      effort: model.effort === 'unknown' ? 'medium' : model.effort,
      prompt,
      systemPrompt,
      promptTemplateVersion: 'bench-v1',
      timeoutMs: 180_000,
      taskClass,
      stageRole,
    },
    `bench:${callId}`,
  );
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const modeArg = args.includes('--live') ? 'live' : 'mock';
  const resumeMode = args.includes('--resume');
  const armIdx = args.indexOf('--arm');
  const armFilter = armIdx >= 0 && args[armIdx + 1] ? args[armIdx + 1]!.split(',') : undefined;
  const taskFilterIdx = args.indexOf('--tasks');
  const taskFilter = taskFilterIdx >= 0 && args[taskFilterIdx + 1] ? args[taskFilterIdx + 1]!.split(',') : undefined;
  const outIdx = args.indexOf('--out');
  const dateStr = new Date().toISOString().slice(0, 10);
  const outDir =
    outIdx >= 0 && args[outIdx + 1]
      ? path.resolve(args[outIdx + 1]!)
      : path.resolve(process.cwd(), 'bench', 'results', `${dateStr}-${modeArg}`);
  const suiteId = path.basename(outDir);

  if (modeArg === 'live' && process.env.CONCLAVE_OFFLINE_ONLY === '1') {
    throw new Error('Cannot run --live when CONCLAVE_OFFLINE_ONLY=1');
  }

  fs.mkdirSync(outDir, { recursive: true });
  const checkpointPath = path.join(outDir, 'checkpoint.json');

  const tasksDir = path.resolve(process.cwd(), 'bench', 'tasks');
  const tasks = loadTasks(tasksDir, taskFilter);
  if (tasks.length === 0) throw new Error('No benchmark tasks selected');

  const radar = loadLatestRadarSnapshot() ?? buildSyntheticTestRadarSnapshot();
  const registry = new AdapterRegistry();
  const discovery = await registry.discoverReachableModels({
    mode: modeArg === 'live' ? 'live' : 'mock',
  });
  const eligibleModels = discovery.models.filter((m) => m.available);
  if (eligibleModels.length === 0) {
    throw new Error('No eligible reachable models discovered');
  }

  // Dynamically select top reachable model per distinct available lab from the pinned radar snapshot.
  const probeIntake = analyzePromptIntake('Build a complex algorithmic system with web frontend and formal verification');
  const probeStage = buildExecutionDag(probeIntake, 'quick')[0]!;
  const probeRoute = routeStages([probeStage], {
    snapshot: radar,
    reachableModels: eligibleModels,
    pools: discovery.pools,
  }).get(probeStage.id);

  const rankedAll = [probeRoute?.selected, ...(probeRoute?.runnersUp ?? [])].filter(
    (c): c is NonNullable<typeof c> => Boolean(c),
  );
  const topByLab = new Map<string, ReachableModel>();
  for (const c of rankedAll) {
    if (topByLab.has(c.lab)) continue;
    const found = eligibleModels.find((m) => m.route === c.route && m.routeModelId === c.routeModelId);
    if (found) topByLab.set(c.lab, found);
  }
  for (const m of eligibleModels) {
    if (!topByLab.has(m.lab)) topByLab.set(m.lab, m);
  }

  const labModels = Array.from(topByLab.values());
  const agyPool = discovery.pools.find((p) => p.poolId === 'agy-cli:gemini');
  const agyLowHeadroom = (agyPool?.minRemainingFraction ?? 1) < 0.5;
  const codexTop = labModels.find((m) => m.route === 'codex-cli');
  const agyTop = labModels.find((m) => m.route === 'agy-cli');

  const b1Model = agyLowHeadroom && codexTop ? codexTop : (labModels[0] ?? eligibleModels[0]!);
  const b2Model =
    (b1Model.route === 'codex-cli' ? agyTop : codexTop) ??
    labModels.find((m) => m.lab !== b1Model.lab) ??
    b1Model;

  // Load incremental checkpoint if --resume
  let results: BenchTaskResult[] = [];
  let taskHashes: Record<string, string> = {};
  if (resumeMode && fs.existsSync(checkpointPath)) {
    const ckpt = JSON.parse(fs.readFileSync(checkpointPath, 'utf8')) as {
      provenance?: string;
      results?: BenchTaskResult[];
      taskHashes?: Record<string, string>;
    };
    if (ckpt.provenance && ckpt.provenance !== modeArg) {
      throw new Error(`Refusing to mix provenances: checkpoint is ${ckpt.provenance}, requested ${modeArg}`);
    }
    results = ckpt.results ?? [];
    taskHashes = ckpt.taskHashes ?? {};
    console.log(`Resumed ${results.length} completed arm result(s) from ${checkpointPath}`);
  }

  const saveCheckpoint = () => {
    fs.writeFileSync(
      checkpointPath,
      `${JSON.stringify({ provenance: modeArg, radarSnapshotId: radar.snapshotId, taskHashes, results }, null, 2)}\n`,
    );
  };

  const hasResult = (taskId: string, systemId: BenchTaskResult['systemId']) =>
    results.some((r) => r.taskId === taskId && r.systemId === systemId) ||
    Boolean(armFilter && !armFilter.includes(systemId));

  const ledgerBefore = readQuotaLedger();
  console.log(`\n=== Conclave Benchmark Pilot (${suiteId}, mode=${modeArg}, resume=${resumeMode}) ===`);
  console.log(`Pinned radar: ${radar.snapshotId} (synthetic=${radar.synthetic})`);
  console.log(`Tasks (n=${tasks.length}): ${tasks.map((t) => t.task.id).join(', ')}`);
  console.log(`B1 primary:   ${b1Model.displayName} [${b1Model.lab} via ${b1Model.route}]`);
  console.log(`B2 alt-lab:   ${b2Model.displayName} [${b2Model.lab} via ${b2Model.route}]`);
  if (agyPool?.minRemainingFraction !== null && agyPool?.minRemainingFraction !== undefined) {
    console.log(`agy:gemini headroom: ${Math.round(agyPool.minRemainingFraction * 100)}% (floor=15%)`);
  }
  console.log(`Current ledger counts (${ledgerBefore.dateKey}): ${JSON.stringify(ledgerBefore.counts)}\n`);

  const sysPromptBase =
    'You are an expert software, math, and systems engineer. Follow every requirement and output schema strictly without commentary outside requested formats.';

  for (const { task, sha256 } of tasks) {
    taskHashes[task.id] = `sha256:${sha256}`;
    console.log(`\n--- Task: ${task.id} (${task.taskClass}) ---`);

    // 1. B1: Single Strongest 1-shot
    if (!hasResult(task.id, 'b1_strongest')) {
      const t0 = Date.now();
      const res = await runSingleCall(
        registry,
        b1Model,
        task.prompt,
        sysPromptBase,
        `bench-${suiteId}-${task.id}-b1`,
        task.taskClass,
        'implementer',
      );
      const grade = res.ok
        ? await gradeTaskOutput(task.id, res.text, { skipBrowser: false })
        : { passed: false, score: 0, summary: `Adapter error: ${res.errorMessage ?? res.errorKind}` };
      const wallMs = Date.now() - t0;
      console.log(`  [B1 ${b1Model.displayName}] pass=${grade.passed} score=${(grade.score * 100).toFixed(0)} (${(wallMs / 1000).toFixed(1)}s) — ${grade.summary}`);
      results.push({
        taskId: task.id,
        title: task.title,
        taskClass: task.taskClass,
        systemId: 'b1_strongest',
        provenance: modeArg,
        passed: grade.passed,
        score: grade.score,
        callsUsed: 1,
        totalTokens: res.usage.totalTokens,
        wallMs,
        modelsUsed: [res.resolvedModelId],
        summary: grade.summary,
      });
      saveCheckpoint();
    } else {
      console.log(`  [B1] skipped (already in checkpoint)`);
    }

    // 2. B2: Alt-Lab Frontier 1-shot
    if (!hasResult(task.id, 'b2_alt_frontier')) {
      const t0 = Date.now();
      const res = await runSingleCall(
        registry,
        b2Model,
        task.prompt,
        sysPromptBase,
        `bench-${suiteId}-${task.id}-b2`,
        task.taskClass,
        'implementer',
      );
      const grade = res.ok
        ? await gradeTaskOutput(task.id, res.text, { skipBrowser: false })
        : { passed: false, score: 0, summary: `Adapter error: ${res.errorMessage ?? res.errorKind}` };
      const wallMs = Date.now() - t0;
      console.log(`  [B2 ${b2Model.displayName}] pass=${grade.passed} score=${(grade.score * 100).toFixed(0)} (${(wallMs / 1000).toFixed(1)}s) — ${grade.summary}`);
      results.push({
        taskId: task.id,
        title: task.title,
        taskClass: task.taskClass,
        systemId: 'b2_alt_frontier',
        provenance: modeArg,
        passed: grade.passed,
        score: grade.score,
        callsUsed: 1,
        totalTokens: res.usage.totalTokens,
        wallMs,
        modelsUsed: [res.resolvedModelId],
        summary: grade.summary,
      });
      saveCheckpoint();
    } else {
      console.log(`  [B2] skipped (already in checkpoint)`);
    }

    // 3. B3: Matched Self-Refine (same B1 model, 2 calls: Draft + Self-Audit/Revise)
    if (!hasResult(task.id, 'b3_self_refine')) {
      const t0 = Date.now();
      const draft = await runSingleCall(
        registry,
        b1Model,
        task.prompt,
        sysPromptBase,
        `bench-${suiteId}-${task.id}-b3-draft`,
        task.taskClass,
        'implementer',
      );
      let finalOutput = draft.text;
      let callsUsed = 1;
      let totalTokens = draft.usage.totalTokens;
      const modelsUsed = [draft.resolvedModelId];

      if (draft.ok) {
        const refinePrompt = `Review your previous solution carefully for subtle edge cases, mathematical or algorithmic mistakes, missing constraints, accessibility/contrast issues, or schema violations. Produce the complete improved final answer obeying the original output format.\n\nOriginal task:\n${task.prompt}\n\nYour previous draft:\n${draft.text.slice(0, 14_000)}`;
        const refined = await runSingleCall(
          registry,
          b1Model,
          refinePrompt,
          sysPromptBase,
          `bench-${suiteId}-${task.id}-b3-refine`,
          task.taskClass,
          'implementer',
        );
        callsUsed++;
        totalTokens += refined.usage.totalTokens;
        if (refined.ok && refined.text.trim().length > 0) {
          finalOutput = refined.text;
        }
      }

      const grade = draft.ok
        ? await gradeTaskOutput(task.id, finalOutput, { skipBrowser: false })
        : { passed: false, score: 0, summary: `Adapter error: ${draft.errorMessage ?? draft.errorKind}` };
      const wallMs = Date.now() - t0;
      console.log(`  [B3 Self-Refine] pass=${grade.passed} score=${(grade.score * 100).toFixed(0)} calls=${callsUsed} (${(wallMs / 1000).toFixed(1)}s) — ${grade.summary}`);
      results.push({
        taskId: task.id,
        title: task.title,
        taskClass: task.taskClass,
        systemId: 'b3_self_refine',
        provenance: modeArg,
        passed: grade.passed,
        score: grade.score,
        callsUsed,
        totalTokens,
        wallMs,
        modelsUsed,
        summary: grade.summary,
      });
      saveCheckpoint();
    } else {
      console.log(`  [B3] skipped (already in checkpoint)`);
    }

    // 4. Conclave Team: Dynamic Radar Routing + Cross-Lab Critique + Targeted Repair (+ Fallback on Timeout)
    if (!hasResult(task.id, 'conclave_team')) {
      const t0 = Date.now();
      const intake = analyzePromptIntake(task.prompt);
      const dag = buildExecutionDag(intake, 'standard');
      const decisions = routeStages(dag, {
        snapshot: radar,
        reachableModels: eligibleModels,
        pools: discovery.pools,
      });

      const draftStage = dag.find((s) => s.role === 'implementer' || s.role === 'specialist') ?? dag[0]!;
      const criticStage = dag.find((s) => s.role === 'critic');
      const draftDecision = decisions.get(draftStage.id);
      const criticChoice = criticStage ? decisions.get(criticStage.id)?.selected : null;

      const resolveModel = (cand: { route: string; routeModelId: string } | null | undefined) =>
        cand ? eligibleModels.find((m) => m.route === cand.route && m.routeModelId === cand.routeModelId) : undefined;

      let draftModel = resolveModel(draftDecision?.selected) ?? b1Model;
      let draft = await runSingleCall(
        registry,
        draftModel,
        task.prompt,
        sysPromptBase,
        `bench-${suiteId}-${task.id}-team-draft`,
        task.taskClass,
        'implementer',
      );

      let callsUsed = 1;
      let totalTokens = draft.usage.totalTokens;
      const modelsUsed = new Set<string>([draft.resolvedModelId]);

      // Conclave fallback rerouting if primary draft adapter errors or times out
      if (!draft.ok) {
        const fallbackCand = (draftDecision?.runnersUp ?? []).find(
          (r) => r.route !== draftModel.route || r.routeModelId !== draftModel.routeModelId,
        );
        const fallbackModel = resolveModel(fallbackCand) ?? (draftModel.route === b1Model.route ? b2Model : b1Model);
        console.log(`    -> primary draft (${draftModel.displayName}) failed (${draft.errorKind}); rerouting to ${fallbackModel.displayName}`);
        draftModel = fallbackModel;
        draft = await runSingleCall(
          registry,
          draftModel,
          task.prompt,
          sysPromptBase,
          `bench-${suiteId}-${task.id}-team-draft-fallback`,
          task.taskClass,
          'implementer',
        );
        callsUsed++;
        totalTokens += draft.usage.totalTokens;
        modelsUsed.add(draft.resolvedModelId);
      }

      // Enforce distinct lab for critic relative to actual draftModel
      const routedCritic = resolveModel(criticChoice);
      const criticModel =
        (routedCritic && routedCritic.lab !== draftModel.lab ? routedCritic : undefined) ??
        eligibleModels.find((m) => m.lab !== draftModel.lab) ??
        (draftModel.lab === b1Model.lab ? b2Model : b1Model);

      let finalOutput = draft.text;

      if (draft.ok) {
        const critiquePrompt = `You are an independent cross-lab verifier/critic. Audit this draft strictly against every requirement in the task. Identify any concrete bugs, edge-case failures, math errors, missing citations, accessibility/contrast defects, or schema violations. Return ONLY JSON: {"approved": boolean, "issues": ["concrete defect with exact fix"]}.\n\nTask:\n${task.prompt}\n\nDraft to audit:\n${draft.text.slice(0, 14_000)}`;
        const critique = await runSingleCall(
          registry,
          criticModel,
          critiquePrompt,
          'Be thorough and skeptical. Only set approved=true if every edge case and constraint is demonstrably satisfied.',
          `bench-${suiteId}-${task.id}-team-critique`,
          task.taskClass,
          'critic',
        );
        callsUsed++;
        totalTokens += critique.usage.totalTokens;
        modelsUsed.add(critique.resolvedModelId);

        let verifierNote = '';
        let verifierFailed = false;
        if (task.deliverable === 'web_app') {
          const preCheck = await gradeTaskOutput(task.id, draft.text, { skipBrowser: false });
          if (!preCheck.passed) {
            verifierFailed = true;
            verifierNote = `\nIndependent browser/axe verifier diagnostic: ${preCheck.summary}`;
          }
        }

        const critiqueApproved = /"approved"\s*:\s*true/i.test(critique.text) && !verifierFailed;
        if (!critiqueApproved || verifierFailed) {
          const repairPrompt = `Apply every valid correction from the independent cross-lab critique and verifier diagnostics below, and return the complete corrected final output strictly in the original format.\n\nOriginal task:\n${task.prompt}\n\nPrevious draft:\n${draft.text.slice(0, 12_000)}\n\nCross-lab critique (${criticModel.displayName}):\n${critique.text.slice(0, 4_000)}${verifierNote}`;
          const repair = await runSingleCall(
            registry,
            draftModel,
            repairPrompt,
            sysPromptBase,
            `bench-${suiteId}-${task.id}-team-repair`,
            task.taskClass,
            'repairer',
          );
          callsUsed++;
          totalTokens += repair.usage.totalTokens;
          if (repair.ok && repair.text.trim().length > 0) {
            finalOutput = repair.text;
          }
        }
      }

      const grade = draft.ok
        ? await gradeTaskOutput(task.id, finalOutput, { skipBrowser: false })
        : { passed: false, score: 0, summary: `Adapter error: ${draft.errorMessage ?? draft.errorKind}` };
      const wallMs = Date.now() - t0;
      console.log(
        `  [Team ${Array.from(modelsUsed).join(' + ')}] pass=${grade.passed} score=${(grade.score * 100).toFixed(0)} calls=${callsUsed} (${(wallMs / 1000).toFixed(1)}s) — ${grade.summary}`,
      );
      results.push({
        taskId: task.id,
        title: task.title,
        taskClass: task.taskClass,
        systemId: 'conclave_team',
        provenance: modeArg,
        passed: grade.passed,
        score: grade.score,
        callsUsed,
        totalTokens,
        wallMs,
        modelsUsed: Array.from(modelsUsed),
        summary: grade.summary,
      });
      saveCheckpoint();
    } else {
      console.log(`  [Team] skipped (already in checkpoint)`);
    }
  }

  const systems = aggregateSystemSummaries(results, SYSTEM_LABELS);
  const pairwiseVsTeam = computePairwiseVsTeam(results, 'conclave_team');
  const ledgerAfter = readQuotaLedger();
  const uniqueTasks = new Set(results.map((r) => r.taskId)).size;

  const manifest: BenchSuiteManifest = {
    schemaVersion: '1.0.0',
    suiteId,
    createdAt: new Date().toISOString(),
    gitSha: getGitSha(),
    provenance: modeArg,
    radarSnapshotId: radar.snapshotId,
    taskHashes,
    notes: [
      `Executed in strictly isolated ${modeArg.toUpperCase()} provenance (never mixed with replay or synthetic results).`,
      `Grading harnesses (hidden bwrap unit tests, exact Markov recomputation, citation grounding audit, Playwright + axe-core) execute completely outside model-visible workspaces.`,
      `Reachable live adapters at run time: ${Array.from(new Set(eligibleModels.map((m) => `${m.route} (${m.lab})`))).join(', ')}.`,
      `Pilot sample size n=${uniqueTasks}; Wilson 95% CIs and paired bootstrap intervals are reported transparently alongside exact wins/ties/losses.`,
      `Total calls recorded in quota ledger delta: ${JSON.stringify(ledgerAfter.counts)} (nightly ceilings: claude=30, codex=30, agy=80).`,
    ],
    systems,
    pairwiseVsTeam,
    results,
  };

  const written = writeBenchmarkArtifacts(outDir, manifest);
  console.log(`\n=== Benchmark Artifacts Written ===`);
  console.log(`  Manifest: ${written.manifestPath}`);
  console.log(`  Report:   ${written.markdownPath}`);
  console.log(`  SVG:      ${written.svgPath}\n`);
}

main().catch((err) => {
  console.error('Benchmark runner failed:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
