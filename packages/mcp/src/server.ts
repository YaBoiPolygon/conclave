import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import {
  AdapterRegistry,
  CAPABILITIES,
  CONCLAVE_VERSION,
  RUN_DEPTHS,
  RUN_MODES,
  analyzePromptIntake,
  buildExecutionDag,
  buildSyntheticTestRadarSnapshot,
  checkRecursionGuard,
  executeConclaveRun,
  listRuns,
  loadLatestRadarSnapshot,
  loadRunManifest,
  readQuotaLedger,
  refreshRadar,
  routeStages,
} from '@conclave/core';

export interface ConclaveMcpOptions {
  homeDir?: string;
  allowLiveRun?: boolean;
}

function jsonText(value: unknown): { content: Array<{ type: 'text'; text: string }> } {
  return {
    content: [{ type: 'text', text: JSON.stringify(value, null, 2) }],
  };
}

export function getMcpServerInfo(): { name: string; version: string } {
  return { name: 'conclave', version: CONCLAVE_VERSION };
}

export function createConclaveMcpServer(options: ConclaveMcpOptions = {}): McpServer {
  const server = new McpServer(getMcpServerInfo());
  const homeDir = options.homeDir;
  const allowLiveDefault = options.allowLiveRun ?? process.env.CONCLAVE_MCP_ALLOW_LIVE === '1';

  server.registerTool(
    'conclave_route',
    {
      title: 'Plan & Route Prompt (0 Model Calls)',
      description:
        'Classify a task, build a validated stage DAG, and select models dynamically from live public benchmark radar evidence without spending any model calls.',
      inputSchema: {
        prompt: z.string().min(1).describe('User task prompt to plan and route'),
        depth: z.enum(RUN_DEPTHS).optional().default('standard').describe('Team depth: quick, standard, or max'),
        mode: z
          .enum(['dry-run', 'mock', 'replay'])
          .optional()
          .default('dry-run')
          .describe('Discovery mode for reachable models (0 model calls)'),
        only: z.array(z.string()).optional().describe('Restrict routing to matching routes/labs/models'),
        exclude: z.array(z.string()).optional().describe('Exclude matching routes/labs/models'),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ prompt, depth, mode, only, exclude }) => {
      const intake = analyzePromptIntake(prompt);
      const stages = buildExecutionDag(intake, depth);
      const loaded = loadLatestRadarSnapshot(homeDir);
      const radar = loaded ?? buildSyntheticTestRadarSnapshot();
      const registry = new AdapterRegistry({ homeDir });
      const effectiveMode = process.env.CONCLAVE_OFFLINE_ONLY === '1' && mode === 'dry-run' ? 'mock' : mode;
      const { models, pools } = await registry.discoverReachableModels({
        mode: effectiveMode,
        only,
        exclude,
      });
      const decisions = routeStages(stages, { snapshot: radar, reachableModels: models, pools });

      return jsonText({
        taskClass: intake.taskClass,
        deliverable: intake.deliverable,
        depth,
        discoveryMode: effectiveMode,
        radarSnapshotId: radar.snapshotId,
        radarCreatedAt: radar.createdAt,
        radarSynthetic: radar.synthetic,
        callsSpent: 0,
        pools: pools.map((p) => ({
          poolId: p.poolId,
          adapterId: p.adapterId,
          available: p.available,
          minRemainingFraction: p.minRemainingFraction,
          cooldownUntil: p.cooldownUntil ?? null,
        })),
        stages: stages.map((s) => {
          const dec = decisions.get(s.id);
          return {
            id: s.id,
            title: s.title,
            role: s.role,
            dependsOn: s.dependsOn,
            capabilityWeights: s.capabilityWeights,
            requireDifferentLabFrom: s.requireDifferentLabFrom,
            selected: dec?.selected ?? null,
            runnersUp: (dec?.runnersUp ?? []).slice(0, 3),
            rejectedCount: dec?.rejected.length ?? 0,
            diversityNote: dec?.diversityNote ?? null,
            substitutionNote: dec?.substitutionNote ?? null,
          };
        }),
      });
    },
  );

  server.registerTool(
    'conclave_radar',
    {
      title: 'Inspect Live Benchmark Radar',
      description:
        'Return current benchmark radar capability leaders, source health, data dates, observation coverage, and unresolved model aliases.',
      inputSchema: {
        capability: z.enum(CAPABILITIES).optional().describe('Optional capability filter'),
        limit: z.number().int().min(1).max(30).optional().default(10).describe('Max models per capability'),
        includeUnresolved: z.boolean().optional().default(false).describe('Include unresolved benchmark aliases'),
        refresh: z.boolean().optional().default(false).describe('Attempt live HTTP refresh (disabled when CONCLAVE_OFFLINE_ONLY=1)'),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ capability, limit, includeUnresolved, refresh }) => {
      let snapshot = loadLatestRadarSnapshot(homeDir);
      let warnings: string[] = [];
      if (refresh) {
        const report = await refreshRadar({ homeDir, force: true });
        snapshot = report.snapshot;
        warnings = report.warnings;
      }
      if (!snapshot) {
        snapshot = buildSyntheticTestRadarSnapshot();
        warnings.push('No local radar snapshot found; returning synthetic fallback. Run `conclave radar refresh`.');
      }

      const leaders = capability
        ? { [capability]: (snapshot.capabilityLeaders[capability] ?? []).slice(0, limit) }
        : Object.fromEntries(
            Object.entries(snapshot.capabilityLeaders).map(([cap, list]) => [cap, list.slice(0, limit)]),
          );

      return jsonText({
        snapshotId: snapshot.snapshotId,
        createdAt: snapshot.createdAt,
        synthetic: snapshot.synthetic,
        totalObservations: snapshot.totalObservations,
        deduplicatedCount: snapshot.deduplicatedCount,
        modelProfileCount: snapshot.models.length,
        catalogEntryCount: snapshot.catalog.length,
        warnings,
        sources: snapshot.sources.map((s) => ({
          sourceId: s.sourceId,
          name: s.name,
          kind: s.kind,
          status: s.status,
          lastValidDataDate: s.lastValidDataDate,
          observationCount: s.observationCount,
          catalogCount: s.catalogCount,
          license: s.license,
          degradedReason: s.degradedReason ?? null,
        })),
        leaders,
        unresolvedAliases: includeUnresolved ? snapshot.unresolvedAliases : undefined,
        unresolvedAliasCount: snapshot.unresolvedAliases.length,
      });
    },
  );

  server.registerTool(
    'conclave_models',
    {
      title: 'Discover Reachable Models & Quota Pools',
      description: 'List models reachable through local CLIs and enabled adapters along with current quota pool health.',
      inputSchema: {
        mode: z.enum(RUN_MODES).optional().default('dry-run').describe('Discovery mode: dry-run, mock, replay, or live'),
        only: z.array(z.string()).optional(),
        exclude: z.array(z.string()).optional(),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ mode, only, exclude }) => {
      const effectiveMode = process.env.CONCLAVE_OFFLINE_ONLY === '1' && (mode === 'live' || mode === 'dry-run') ? 'mock' : mode;
      const registry = new AdapterRegistry({ homeDir });
      const { models, pools } = await registry.discoverReachableModels({ mode: effectiveMode, only, exclude });
      return jsonText({
        mode: effectiveMode,
        modelCount: models.length,
        availableCount: models.filter((m) => m.available).length,
        pools,
        models,
      });
    },
  );

  server.registerTool(
    'conclave_status',
    {
      title: 'Inspect Conclave Status, Quota Ledger & Runs',
      description: 'Return quota usage against ceilings, cooldowns, recent run summaries, or details for a specific runId.',
      inputSchema: {
        runId: z.string().optional().describe('Optional run ID to inspect in full'),
        limit: z.number().int().min(1).max(50).optional().default(10).describe('Max recent runs to list'),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ runId, limit }) => {
      const ledger = readQuotaLedger(homeDir);
      if (runId) {
        const manifest = loadRunManifest(runId, homeDir);
        if (!manifest) {
          return {
            isError: true,
            ...jsonText({ error: `Run not found: ${runId}` }),
          };
        }
        return jsonText({ ledger, run: manifest });
      }
      const runs = listRuns(homeDir).slice(0, limit);
      return jsonText({
        version: CONCLAVE_VERSION,
        ledger,
        recentRuns: runs.map((r) => ({
          runId: r.runId,
          createdAt: r.createdAt,
          taskClass: r.taskClass,
          depth: r.depth,
          mode: r.mode,
          status: r.status,
          callsUsed: r.callsUsed,
          materializedFiles: r.materializedFiles,
          verificationPassed: r.verificationChecks.filter((c) => c.passed).length,
          verificationTotal: r.verificationChecks.length,
        })),
      });
    },
  );

  server.registerTool(
    'conclave_run',
    {
      title: 'Execute Multi-Model Team Run',
      description:
        'Execute a Conclave team DAG run. Defaults to dry-run; live model calls require explicit confirmLive=true (or CONCLAVE_MCP_ALLOW_LIVE=1).',
      inputSchema: {
        prompt: z.string().min(1).describe('Task prompt to execute'),
        depth: z.enum(RUN_DEPTHS).optional().default('standard'),
        mode: z.enum(RUN_MODES).optional().default('dry-run'),
        maxCalls: z.number().int().min(1).max(12).optional().default(6),
        only: z.array(z.string()).optional(),
        exclude: z.array(z.string()).optional(),
        workspaceDir: z.string().optional(),
        confirmLive: z.boolean().optional().default(false).describe('Must be true to permit live model invocations'),
        skipBrowserVerify: z.boolean().optional().default(false),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async ({ prompt, depth, mode, maxCalls, only, exclude, workspaceDir, confirmLive, skipBrowserVerify }) => {
      try {
        checkRecursionGuard();
      } catch (err) {
        return {
          isError: true,
          ...jsonText({ error: err instanceof Error ? err.message : String(err) }),
        };
      }

      if (mode === 'live' && !confirmLive && !allowLiveDefault) {
        return {
          isError: true,
          ...jsonText({
            error:
              'Live execution via MCP requires opt-in: pass confirmLive=true (or set CONCLAVE_MCP_ALLOW_LIVE=1). Use mode="dry-run" or mode="mock" for 0-call execution.',
          }),
        };
      }

      if (mode === 'live' && process.env.CONCLAVE_OFFLINE_ONLY === '1') {
        return {
          isError: true,
          ...jsonText({ error: 'Live execution blocked because CONCLAVE_OFFLINE_ONLY=1 is active.' }),
        };
      }

      const manifest = await executeConclaveRun({
        prompt,
        depth,
        mode,
        maxCalls,
        only,
        exclude,
        workspaceDir,
        homeDir,
        skipBrowserVerify,
      });

      return jsonText({
        runId: manifest.runId,
        status: manifest.status,
        taskClass: manifest.taskClass,
        depth: manifest.depth,
        mode: manifest.mode,
        callsUsed: manifest.callsUsed,
        repairRoundsUsed: manifest.repairRoundsUsed,
        materializedFiles: manifest.materializedFiles,
        workspaceDir: manifest.workspaceDir ?? null,
        verificationChecks: manifest.verificationChecks,
        stages: manifest.stages.map((s) => ({
          id: s.id,
          role: s.role,
          status: s.status,
          resolvedModelId: s.resolvedModelId ?? null,
          lab: s.routeDecision?.selected?.lab ?? null,
          durationMs: s.durationMs ?? null,
        })),
        finalOutput: manifest.finalOutput ?? null,
        errorSummary: manifest.errorSummary ?? null,
      });
    },
  );

  return server;
}

export async function startStdioMcpServer(options: ConclaveMcpOptions = {}): Promise<McpServer> {
  const server = createConclaveMcpServer(options);
  const transport = new StdioServerTransport();
  await server.connect(transport);
  return server;
}
