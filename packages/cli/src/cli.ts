import fs from 'node:fs';
import path from 'node:path';
import {
  AdapterRegistry,
  CAPABILITIES,
  CONCLAVE_VERSION,
  analyzePromptIntake,
  buildExecutionDag,
  buildSyntheticTestRadarSnapshot,
  computeHistoryGaps,
  executeConclaveRun,
  listRuns,
  loadLatestRadarSnapshot,
  loadRadarHistory,
  loadRunEvents,
  loadRunManifest,
  readQuotaLedger,
  refreshRadar,
  resolveChromiumExecutable,
  resumeConclaveRun,
  routeStages,
  verifySandboxContainment,
  type Capability,
  type RunDepth,
  type RunMode,
} from '@conclave/core';
import { startStdioMcpServer } from '@conclave/mcp';
import { startConclaveServer } from './server.js';

export interface CliIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  homeDir?: string;
}

const DEFAULT_IO: CliIo = {
  stdout: (t) => process.stdout.write(t),
  stderr: (t) => process.stderr.write(t),
};

interface ParsedArgs {
  positionals: string[];
  flags: Record<string, string | boolean | string[]>;
}

function parseArgv(argv: string[]): ParsedArgs {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean | string[]> = {};
  const valueFlags = new Set([
    'depth',
    'only',
    'exclude',
    'max-calls',
    'workspace',
    'port',
    'limit',
    'home',
    'bench-dir',
  ]);

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--') {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      if (eq >= 0) {
        const k = arg.slice(2, eq);
        const v = arg.slice(eq + 1);
        flags[k] = v;
      } else {
        const k = arg.slice(2);
        if (valueFlags.has(k) && i + 1 < argv.length && !argv[i + 1]!.startsWith('--')) {
          flags[k] = argv[++i]!;
        } else {
          flags[k] = true;
        }
      }
    } else if (arg === '-h') {
      flags.help = true;
    } else if (arg === '-v') {
      flags.version = true;
    } else {
      positionals.push(arg);
    }
  }
  return { positionals, flags };
}

function splitList(val: string | boolean | string[] | undefined): string[] | undefined {
  if (!val || typeof val === 'boolean') return undefined;
  const arr = Array.isArray(val) ? val : val.split(',');
  const cleaned = arr.map((s) => s.trim()).filter(Boolean);
  return cleaned.length > 0 ? cleaned : undefined;
}

function pad(str: string, width: number): string {
  return str.length >= width ? str.slice(0, width) : str + ' '.repeat(width - str.length);
}

function printHelp(io: CliIo): void {
  io.stdout(`Conclave v${CONCLAVE_VERSION} — Evidence-driven multi-model prompt router & team orchestrator

Usage:
  conclave "<prompt>" [options]       Plan, dynamically route, and run a multi-model team DAG
  conclave radar [capability]         Show live benchmark radar capability leaders & source health
  conclave radar refresh [--force]    Fetch fresh public benchmark sources (0 model calls)
  conclave radar history [capability] Show stored radar snapshot timeline & gap audit
  conclave models [--mock|--replay]   List reachable models & quota pool eligibility
  conclave doctor                     Verify local CLIs, bwrap containment, Chromium & radar cache
  conclave serve [--port 4173]        Launch localhost-only (127.0.0.1) instrument dashboard
  conclave mcp                        Start stdio MCP server (JSON-RPC only on stdout)
  conclave runs [run-id]              List past runs or inspect/resume a specific run
  conclave bench [--results]          Inspect pre-registered benchmark tasks and stored results

Run options:
  --depth quick|standard|max          Execution DAG depth (default: standard)
  --dry-run                           Plan and route only (0 model calls)
  --mock                              Run deterministic offline mock pipeline (0 live calls)
  --replay                            Replay recorded fixture responses (0 live calls)
  --only <a,b>                        Restrict routing to matching routes, labs, or models
  --exclude <a,b>                     Exclude matching routes, labs, or models
  --max-calls <n>                     Hard per-run call ceiling (default: 6)
  --workspace <dir>                   Output directory for materialized project files
  --skip-browser-verify               Skip Playwright/axe browser checks
  --json                              Emit machine-readable JSON output
  --help, -h                          Show this help message
  --version, -v                       Show Conclave version
`);
}

export async function runCli(argv: string[], ioInput: Partial<CliIo> = {}): Promise<number> {
  const io: CliIo = { ...DEFAULT_IO, ...ioInput };
  const { positionals, flags } = parseArgv(argv);
  const asJson = flags.json === true;
  const homeDir = typeof flags.home === 'string' ? flags.home : io.homeDir;

  if (flags.version) {
    io.stdout(asJson ? `${JSON.stringify({ version: CONCLAVE_VERSION })}\n` : `conclave ${CONCLAVE_VERSION}\n`);
    return 0;
  }

  if (flags.help || positionals.length === 0) {
    printHelp(io);
    return 0;
  }

  const cmd = positionals[0]!;

  // --- conclave mcp ---
  if (cmd === 'mcp') {
    await startStdioMcpServer({ homeDir });
    return 0;
  }

  // --- conclave radar ---
  if (cmd === 'radar') {
    const sub = positionals[1];
    if (sub === 'refresh') {
      const report = await refreshRadar({ homeDir, force: flags.force === true });
      if (asJson) {
        io.stdout(`${JSON.stringify(report, null, 2)}\n`);
        return 0;
      }
      io.stdout(
        `Radar ${report.refreshed ? 'refreshed' : 'loaded from cache'} (${report.snapshot.snapshotId})\n` +
          `  Models: ${report.snapshot.models.length} | Deduplicated observations: ${report.snapshot.deduplicatedCount} | Catalog: ${report.snapshot.catalog.length} | Unresolved aliases: ${report.snapshot.unresolvedAliases.length}\n`,
      );
      for (const s of report.snapshot.sources) {
        io.stdout(
          `  - ${pad(s.sourceId, 20)} ${pad(s.status, 10)} data=${pad(s.lastValidDataDate ?? '-', 12)} obs=${s.observationCount}${s.catalogCount ? ` catalog=${s.catalogCount}` : ''}${s.degradedReason ? ` (${s.degradedReason})` : ''}\n`,
        );
      }
      for (const w of report.warnings) io.stderr(`warning: ${w}\n`);
      return 0;
    }

    if (sub === 'history') {
      const cap = positionals[2] as Capability | undefined;
      const points = loadRadarHistory(homeDir);
      const gaps = computeHistoryGaps(points);
      if (asJson) {
        io.stdout(`${JSON.stringify({ capability: cap ?? null, points, gaps }, null, 2)}\n`);
        return 0;
      }
      if (points.length === 0) {
        io.stdout('No radar history recorded yet. Run `conclave radar refresh` to capture a snapshot.\n');
        return 0;
      }
      io.stdout(`Radar history (${points.length} snapshot(s), ${gaps.length} gap(s) > 36h):\n`);
      for (const p of points.slice(-15)) {
        const leader = cap ? p.leaders[cap] : Object.values(p.leaders)[0];
        io.stdout(
          `  ${p.timestamp}  sources_ok=${p.sourcesOk}  obs=${p.totalObservations}  ${cap ?? 'top'}: ${leader ? `${leader.displayName} (${leader.score.toFixed(1)})` : '-'}\n`,
        );
      }
      return 0;
    }

    const snap = loadLatestRadarSnapshot(homeDir) ?? buildSyntheticTestRadarSnapshot();
    const limit = typeof flags.limit === 'string' ? Math.max(1, Number(flags.limit) || 10) : 10;

    if (flags.unresolved === true) {
      if (asJson) {
        io.stdout(`${JSON.stringify({ snapshotId: snap.snapshotId, unresolvedAliases: snap.unresolvedAliases }, null, 2)}\n`);
        return 0;
      }
      io.stdout(`Unresolved aliases (${snap.unresolvedAliases.length}) in ${snap.snapshotId}:\n`);
      for (const a of snap.unresolvedAliases.slice(0, limit * 3)) {
        io.stdout(
          `  ${pad(a.sourceId, 12)} ${pad(a.rawLabel, 38)} obs=${pad(String(a.observationCount), 4)} suggest=${a.suggestedCanonicalId ?? '-'} (${(a.similarity * 100).toFixed(0)}%)\n`,
        );
      }
      return 0;
    }

    const capability = sub && (CAPABILITIES as readonly string[]).includes(sub) ? (sub as Capability) : undefined;
    if (sub && !capability) {
      io.stderr(`Unknown capability "${sub}". Valid capabilities: ${CAPABILITIES.join(', ')}\n`);
      return 1;
    }

    if (asJson) {
      const leaders = capability
        ? { [capability]: (snap.capabilityLeaders[capability] ?? []).slice(0, limit) }
        : Object.fromEntries(
            Object.entries(snap.capabilityLeaders).map(([k, v]) => [k, v.slice(0, limit)]),
          );
      io.stdout(
        `${JSON.stringify(
          {
            snapshotId: snap.snapshotId,
            createdAt: snap.createdAt,
            synthetic: snap.synthetic,
            sources: snap.sources,
            leaders,
          },
          null,
          2,
        )}\n`,
      );
      return 0;
    }

    io.stdout(
      `Conclave Radar (${snap.snapshotId}${snap.synthetic ? ' — SYNTHETIC OFFLINE FALLBACK' : ''})\n` +
        `Created: ${snap.createdAt} | Models: ${snap.models.length} | Observations: ${snap.totalObservations} (${snap.deduplicatedCount} mirrors merged) | Unresolved: ${snap.unresolvedAliases.length}\n\n`,
    );
    const capsToShow: Capability[] = capability
      ? [capability]
      : ['agentic_coding', 'algorithmic_coding', 'frontend_webdev', 'math', 'reasoning', 'writing', 'research'];

    for (const c of capsToShow) {
      const list = (snap.capabilityLeaders[c] ?? []).slice(0, capability ? limit : 5);
      io.stdout(`[${c}]\n`);
      if (list.length === 0) {
        io.stdout('  (no observations)\n');
      } else {
        for (let i = 0; i < list.length; i++) {
          const item = list[i]!;
          io.stdout(
            `  ${pad(`${i + 1}.`, 4)} ${pad(item.displayName, 26)} ${pad(item.lab, 12)} effort=${pad(item.effort, 7)} score=${item.score.toFixed(1)} ±${item.uncertainty.toFixed(1)} cov=${Math.round(item.observedCoverage * 100)}% (n=${item.observationCount})\n`,
          );
        }
      }
      io.stdout('\n');
    }
    return 0;
  }

  // --- conclave models ---
  if (cmd === 'models') {
    const mode: RunMode = flags.mock
      ? 'mock'
      : flags.replay
        ? 'replay'
        : process.env.CONCLAVE_OFFLINE_ONLY === '1'
          ? 'mock'
          : 'dry-run';
    const registry = new AdapterRegistry({ homeDir });
    const discovered = await registry.discoverReachableModels({
      mode,
      only: splitList(flags.only),
      exclude: splitList(flags.exclude),
    });
    if (asJson) {
      io.stdout(`${JSON.stringify({ mode, ...discovered }, null, 2)}\n`);
      return 0;
    }
    io.stdout(`Reachable Models (mode=${mode}, available=${discovered.models.filter((m) => m.available).length}/${discovered.models.length}):\n`);
    for (const m of discovered.models) {
      const status = m.available ? 'READY' : `BLOCKED (${m.unavailableReason ?? 'unavailable'})`;
      io.stdout(
        `  ${pad(m.route, 14)} ${pad(m.displayName, 24)} ${pad(m.lab, 11)} effort=${pad(m.effort, 7)} ${status}\n`,
      );
    }
    return 0;
  }

  // --- conclave doctor ---
  if (cmd === 'doctor') {
    const registry = new AdapterRegistry({ homeDir });
    const adapters = await registry.doctorAll();
    const sandbox = await verifySandboxContainment();
    const chromium = resolveChromiumExecutable();
    const radar = loadLatestRadarSnapshot(homeDir);
    const ledger = readQuotaLedger(homeDir);

    const payload = {
      version: CONCLAVE_VERSION,
      node: process.version,
      offlineOnly: process.env.CONCLAVE_OFFLINE_ONLY === '1',
      sandbox,
      chromium: chromium ? { available: true, path: chromium } : { available: false, path: null },
      radar: radar
        ? {
            cached: true,
            snapshotId: radar.snapshotId,
            createdAt: radar.createdAt,
            synthetic: radar.synthetic,
            models: radar.models.length,
            observations: radar.deduplicatedCount,
          }
        : { cached: false },
      quota: { dateKey: ledger.dateKey, counts: ledger.counts, limits: ledger.limits, cooldowns: ledger.cooldowns },
      adapters,
    };

    if (asJson) {
      io.stdout(`${JSON.stringify(payload, null, 2)}\n`);
      return 0;
    }

    io.stdout(`Conclave Doctor v${CONCLAVE_VERSION} (Node ${process.version})\n\n`);
    io.stdout(
      `Sandbox (bwrap): ${sandbox.bwrapAvailable ? (sandbox.verified ? 'ENFORCED' : 'AVAILABLE (PROBES FAILED)') : 'UNAVAILABLE'}\n`,
    );
    io.stdout(`Chromium:        ${chromium ? `FOUND (${chromium})` : 'NOT FOUND (set CHROMIUM_PATH)'}\n`);
    io.stdout(
      `Radar Cache:     ${radar ? `${radar.snapshotId} (${radar.models.length} models, ${radar.totalObservations} obs${radar.synthetic ? ', synthetic' : ''})` : 'EMPTY (run `conclave radar refresh`)'}\n\n`,
    );
    io.stdout('Adapters:\n');
    for (const a of adapters) {
      io.stdout(
        `  ${pad(a.route, 18)} ${pad(a.status, 14)} ${pad(a.version ?? '-', 14)} ${a.detail}\n`,
      );
    }
    return 0;
  }

  // --- conclave serve ---
  if (cmd === 'serve') {
    const port = typeof flags.port === 'string' ? Number(flags.port) : 4173;
    const running = await startConclaveServer({
      port: Number.isFinite(port) ? port : 4173,
      homeDir,
      allowLiveRuns: flags['allow-live'] === true,
    });
    if (asJson) {
      io.stdout(`${JSON.stringify({ url: running.url, port: running.port })}\n`);
    } else {
      io.stdout(`Conclave Dashboard listening on ${running.url} (loopback 127.0.0.1 only)\n`);
      io.stdout(`Press Ctrl+C to stop.\n`);
    }
    await new Promise<void>((resolve) => {
      const stop = () => {
        void running.close().then(resolve);
      };
      process.once('SIGINT', stop);
      process.once('SIGTERM', stop);
    });
    return 0;
  }

  // --- conclave runs ---
  if (cmd === 'runs') {
    const runId = positionals[1];
    if (runId) {
      if (flags.resume === true) {
        const resumed = await resumeConclaveRun(runId, {
          homeDir,
          skipBrowserVerify: flags['skip-browser-verify'] === true,
        });
        io.stdout(
          asJson
            ? `${JSON.stringify(resumed, null, 2)}\n`
            : `Resumed ${resumed.runId}: status=${resumed.status} calls=${resumed.callsUsed}\n`,
        );
        return 0;
      }
      const manifest = loadRunManifest(runId, homeDir);
      if (!manifest) {
        io.stderr(`Run not found: ${runId}\n`);
        return 1;
      }
      if (flags.events === true) {
        const events = loadRunEvents(runId, homeDir);
        io.stdout(`${JSON.stringify({ runId, events }, null, 2)}\n`);
        return 0;
      }
      if (asJson) {
        io.stdout(`${JSON.stringify(manifest, null, 2)}\n`);
        return 0;
      }
      io.stdout(`Run ${manifest.runId}\n`);
      io.stdout(`  Status:   ${manifest.status} (mode=${manifest.mode}, depth=${manifest.depth}, calls=${manifest.callsUsed}/${manifest.maxCalls})\n`);
      io.stdout(`  Task:     ${manifest.taskClass} — ${manifest.prompt}\n`);
      io.stdout(`  Radar:    ${manifest.radarSnapshotId}${manifest.radarSynthetic ? ' (synthetic)' : ''}\n`);
      io.stdout('  Stages:\n');
      for (const s of manifest.stages) {
        io.stdout(
          `    - ${pad(s.id, 12)} ${pad(s.role, 12)} ${pad(s.status, 10)} model=${s.resolvedModelId ?? s.routeDecision?.selected?.displayName ?? '-'}\n`,
        );
      }
      if (manifest.verificationChecks.length > 0) {
        io.stdout('  Verification:\n');
        for (const c of manifest.verificationChecks) {
          io.stdout(`    - [${c.passed ? 'PASS' : c.blocked ? 'BLOCKED' : 'FAIL'}] ${c.name}: ${c.summary}\n`);
        }
      }
      return 0;
    }

    const runs = listRuns(homeDir);
    if (asJson) {
      io.stdout(`${JSON.stringify({ runs }, null, 2)}\n`);
      return 0;
    }
    if (runs.length === 0) {
      io.stdout('No runs stored yet. Try `conclave "Build a coffee storefront" --mock`.\n');
      return 0;
    }
    io.stdout(`Stored Runs (${runs.length}):\n`);
    for (const r of runs.slice(0, 20)) {
      io.stdout(
        `  ${pad(r.runId, 38)} ${pad(r.status, 18)} ${pad(r.mode, 8)} ${pad(r.taskClass, 20)} calls=${r.callsUsed}\n`,
      );
    }
    return 0;
  }

  // --- conclave bench ---
  if (cmd === 'bench') {
    const benchDir = typeof flags['bench-dir'] === 'string' ? flags['bench-dir'] : path.resolve(process.cwd(), 'bench');
    const tasksDir = path.join(benchDir, 'tasks');
    const resultsDir = path.join(benchDir, 'results');
    const tasks = fs.existsSync(tasksDir)
      ? fs
          .readdirSync(tasksDir)
          .filter((f) => f.endsWith('.json'))
          .map((f) => JSON.parse(fs.readFileSync(path.join(tasksDir, f), 'utf8')))
      : [];
    const results: unknown[] = [];
    if (fs.existsSync(resultsDir)) {
      for (const entry of fs.readdirSync(resultsDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const mPath = path.join(resultsDir, entry.name, 'manifest.json');
        if (fs.existsSync(mPath)) {
          results.push(JSON.parse(fs.readFileSync(mPath, 'utf8')));
        }
      }
    }
    if (asJson) {
      io.stdout(`${JSON.stringify({ tasks, results }, null, 2)}\n`);
      return 0;
    }
    io.stdout(`Pre-registered benchmark tasks: ${tasks.length} | Stored result suites: ${results.length}\n`);
    for (const t of tasks as Array<{ id: string; title: string; taskClass: string }>) {
      io.stdout(`  - ${pad(t.id, 24)} ${pad(t.taskClass, 22)} ${t.title}\n`);
    }
    return 0;
  }

  // --- Default: conclave "<prompt>" ---
  const prompt = positionals.join(' ').trim();
  const depth = (['quick', 'standard', 'max'].includes(String(flags.depth))
    ? String(flags.depth)
    : 'standard') as RunDepth;
  const only = splitList(flags.only);
  const exclude = splitList(flags.exclude);
  const maxCalls = typeof flags['max-calls'] === 'string' ? Math.max(1, Number(flags['max-calls']) || 6) : 6;
  const workspaceDir = typeof flags.workspace === 'string' ? flags.workspace : undefined;

  // Pure dry-run (0 calls, no disk run unless requested)
  if (flags['dry-run'] === true) {
    const intake = analyzePromptIntake(prompt);
    const stages = buildExecutionDag(intake, depth);
    const radar = loadLatestRadarSnapshot(homeDir) ?? buildSyntheticTestRadarSnapshot();
    const registry = new AdapterRegistry({ homeDir });
    const discoveryMode: RunMode = flags.mock
      ? 'mock'
      : flags.replay
        ? 'replay'
        : process.env.CONCLAVE_OFFLINE_ONLY === '1'
          ? 'mock'
          : 'dry-run';
    const { models, pools } = await registry.discoverReachableModels({
      mode: discoveryMode,
      only,
      exclude,
    });
    const decisions = routeStages(stages, { snapshot: radar, reachableModels: models, pools });
    const routed = stages.map((s) => ({
      ...s,
      status: 'routed' as const,
      routeDecision: decisions.get(s.id) ?? null,
    }));

    if (asJson) {
      io.stdout(
        `${JSON.stringify(
          {
            mode: 'dry-run',
            discoveryMode,
            callsSpent: 0,
            intake,
            depth,
            radarSnapshotId: radar.snapshotId,
            radarSynthetic: radar.synthetic,
            pools,
            stages: routed,
          },
          null,
          2,
        )}\n`,
      );
      return 0;
    }

    io.stdout(`Conclave Dry-Run Plan (0 model calls)\n`);
    io.stdout(`  Task class: ${intake.taskClass} | Depth: ${depth} | Radar: ${radar.snapshotId}${radar.synthetic ? ' (synthetic)' : ''}\n\n`);
    for (const s of routed) {
      const sel = s.routeDecision?.selected;
      const target =
        s.role === 'verifier' && !sel
          ? 'LOCAL VERIFIER (deterministic, 0 model calls)'
          : sel
            ? `${sel.displayName} (${sel.lab}, ${sel.route}, score=${sel.weightedScore.toFixed(1)} ±${sel.uncertainty.toFixed(1)})`
            : 'UNAVAILABLE';
      io.stdout(`  [${pad(s.id, 10)}] ${pad(s.role, 12)} -> ${target}\n`);
      if (s.routeDecision?.diversityNote) {
        io.stdout(`      diversity: ${s.routeDecision.diversityNote}\n`);
      }
      if (s.routeDecision?.substitutionNote) {
        io.stdout(`      note: ${s.routeDecision.substitutionNote}\n`);
      }
    }
    return 0;
  }

  const mode: RunMode = flags.mock ? 'mock' : flags.replay ? 'replay' : 'live';
  if (mode === 'live' && process.env.CONCLAVE_OFFLINE_ONLY === '1') {
    io.stderr('Live mode blocked because CONCLAVE_OFFLINE_ONLY=1. Pass --mock, --replay, or --dry-run.\n');
    return 1;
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
    skipBrowserVerify: flags['skip-browser-verify'] === true,
  });

  if (asJson) {
    io.stdout(`${JSON.stringify(manifest, null, 2)}\n`);
    return manifest.status === 'failed' || manifest.status === 'unavailable' ? 1 : 0;
  }

  io.stdout(`Run ${manifest.runId} finished: status=${manifest.status} (mode=${manifest.mode}, calls=${manifest.callsUsed}/${manifest.maxCalls})\n`);
  for (const s of manifest.stages) {
    io.stdout(
      `  - ${pad(s.id, 10)} ${pad(s.role, 12)} ${pad(s.status, 10)} ${s.resolvedModelId ?? s.routeDecision?.selected?.displayName ?? '-'}\n`,
    );
  }
  if (manifest.materializedFiles.length > 0) {
    io.stdout(`Materialized (${manifest.materializedFiles.length} files): ${manifest.materializedFiles.join(', ')}\n`);
  }
  if (manifest.verificationChecks.length > 0) {
    io.stdout('Verification:\n');
    for (const c of manifest.verificationChecks) {
      io.stdout(`  [${c.passed ? 'PASS' : c.blocked ? 'BLOCKED' : 'FAIL'}] ${c.name}: ${c.summary}\n`);
    }
  }
  if (manifest.finalOutput && manifest.materializedFiles.length === 0) {
    io.stdout(`\n${manifest.finalOutput}\n`);
  }
  return manifest.status === 'failed' || manifest.status === 'unavailable' ? 1 : 0;
}
