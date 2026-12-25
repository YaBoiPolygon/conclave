import path from 'node:path';
import {
  appendJsonLine,
  ensureDir,
  getConclavePaths,
  pruneDirectoryOldest,
  readJsonIfExists,
  readJsonLines,
  writeFileAtomic,
  writeJsonAtomic,
  withFileLock,
} from '../storage.js';
import {
  CAPABILITIES,
  RadarSnapshotSchema,
  type Capability,
  type CatalogEntry,
  type Observation,
  type RadarHistoryPoint,
  type RadarSnapshot,
  type SourceHealth,
} from '../types.js';
import { buildRadarSnapshot } from './scoring.js';
import {
  fetchEpochSource,
  fetchLiveBenchSource,
  fetchOpenLmSource,
  fetchOpenRouterCatalogSource,
  fetchSweBenchSource,
  getDisabledAndWithheldSourceHealth,
  type SourceFetchResult,
} from './sources.js';

export interface RadarRefreshOptions {
  homeDir?: string;
  force?: boolean;
  maxAgeHours?: number;
  fetchImpl?: typeof fetch;
  now?: Date;
}

export interface RadarRefreshReport {
  snapshot: RadarSnapshot;
  refreshed: boolean;
  fromCache: boolean;
  warnings: string[];
}

const DEFAULT_MAX_AGE_HOURS = 24;
const MAX_RETAINED_RAW_SNAPSHOTS = 16;
const MAX_RETAINED_SCORED_SNAPSHOTS = 60;

interface CachedSourcePayload {
  sourceId: string;
  observations: Observation[];
  catalog: CatalogEntry[];
  updatedAt: string;
}

export function loadLatestRadarSnapshot(homeDir?: string): RadarSnapshot | null {
  const paths = getConclavePaths(homeDir);
  const raw = readJsonIfExists<unknown>(paths.radarLatestPath);
  if (!raw) return null;
  const parsed = RadarSnapshotSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

export function loadRadarHistory(homeDir?: string): RadarHistoryPoint[] {
  const paths = getConclavePaths(homeDir);
  return readJsonLines<RadarHistoryPoint>(paths.radarHistoryPath);
}

export function computeHistoryGaps(
  points: RadarHistoryPoint[],
  expectedIntervalHours = 36,
): Array<{ from: string; to: string; gapHours: number }> {
  const gaps: Array<{ from: string; to: string; gapHours: number }> = [];
  const sorted = [...points].sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1]!;
    const curr = sorted[i]!;
    const diffHours = (Date.parse(curr.timestamp) - Date.parse(prev.timestamp)) / 3_600_000;
    if (diffHours > expectedIntervalHours) {
      gaps.push({
        from: prev.timestamp,
        to: curr.timestamp,
        gapHours: Number(diffHours.toFixed(1)),
      });
    }
  }
  return gaps;
}

function isSnapshotFresh(snapshot: RadarSnapshot, maxAgeHours: number, now: Date): boolean {
  const ageMs = now.getTime() - Date.parse(snapshot.createdAt);
  return ageMs >= 0 && ageMs < maxAgeHours * 3_600_000;
}

function loadCachedSourcePayload(radarDir: string, sourceId: string): CachedSourcePayload | null {
  return readJsonIfExists<CachedSourcePayload>(path.join(radarDir, 'parsed', `${sourceId}.json`));
}

function saveCachedSourcePayload(radarDir: string, payload: CachedSourcePayload): void {
  writeJsonAtomic(path.join(radarDir, 'parsed', `${payload.sourceId}.json`), payload);
}

export async function refreshRadar(options: RadarRefreshOptions = {}): Promise<RadarRefreshReport> {
  const paths = getConclavePaths(options.homeDir);
  ensureDir(paths.radarDir);
  const now = options.now ?? new Date();
  const maxAgeHours = options.maxAgeHours ?? DEFAULT_MAX_AGE_HOURS;

  const lockPath = path.join(paths.radarDir, '.refresh.lock');

  return withFileLock(lockPath, async () => {
    const existing = loadLatestRadarSnapshot(options.homeDir);
    if (!options.force && existing && !existing.synthetic && isSnapshotFresh(existing, maxAgeHours, now)) {
      return {
        snapshot: existing,
        refreshed: false,
        fromCache: true,
        warnings: [],
      };
    }

    const prevHealthMap = new Map<string, SourceHealth>(
      (existing?.sources ?? []).map((s) => [s.sourceId, s]),
    );
    const warnings: string[] = [];

    const fetchers: Array<{
      id: string;
      run: () => Promise<SourceFetchResult>;
    }> = [
      { id: 'epoch', run: () => fetchEpochSource({ previousHealth: prevHealthMap.get('epoch'), fetchImpl: options.fetchImpl, now }) },
      { id: 'livebench', run: () => fetchLiveBenchSource({ previousHealth: prevHealthMap.get('livebench'), fetchImpl: options.fetchImpl, now }) },
      { id: 'openrouter', run: () => fetchOpenRouterCatalogSource({ previousHealth: prevHealthMap.get('openrouter'), fetchImpl: options.fetchImpl, now }) },
      { id: 'swebench', run: () => fetchSweBenchSource({ previousHealth: prevHealthMap.get('swebench'), fetchImpl: options.fetchImpl, now }) },
      { id: 'openlm', run: () => fetchOpenLmSource({ previousHealth: prevHealthMap.get('openlm'), fetchImpl: options.fetchImpl, now }) },
    ];

    const allHealth: SourceHealth[] = [];
    const allObservations: Observation[] = [];
    const allCatalog: CatalogEntry[] = [];

    // Sequential source refresh to keep memory & network load low on modest hardware
    for (const f of fetchers) {
      const prev = prevHealthMap.get(f.id);
      if (!options.force && prev?.backoffUntil && Date.parse(prev.backoffUntil) > now.getTime()) {
        warnings.push(`Source ${f.id} is in backoff until ${prev.backoffUntil}; retaining cached observations.`);
        allHealth.push({
          ...prev,
          lastAttemptAt: now.toISOString(),
        });
        const cached = loadCachedSourcePayload(paths.radarDir, f.id);
        if (cached) {
          allObservations.push(...cached.observations);
          allCatalog.push(...cached.catalog);
        }
        continue;
      }

      const result = await f.run();
      allHealth.push(result.health);

      if (result.health.status === 'ok') {
        if (result.rawBytes && result.rawExtension) {
          const rawFile = path.join(
            paths.radarRawDir,
            `${f.id}-${now.toISOString().replace(/[:.]/g, '-')}.${result.rawExtension}`,
          );
          writeFileAtomic(rawFile, result.rawBytes);
          pruneDirectoryOldest(paths.radarRawDir, MAX_RETAINED_RAW_SNAPSHOTS);
        }
        saveCachedSourcePayload(paths.radarDir, {
          sourceId: f.id,
          observations: result.observations,
          catalog: result.catalog,
          updatedAt: now.toISOString(),
        });
        allObservations.push(...result.observations);
        allCatalog.push(...result.catalog);
      } else {
        // Preserve last-known-good observations on 304, 429, degraded, or transient error
        if (result.health.status !== 'not_modified' && result.health.degradedReason) {
          warnings.push(`${f.id}: ${result.health.degradedReason}`);
        }
        const cached = loadCachedSourcePayload(paths.radarDir, f.id);
        if (cached) {
          allObservations.push(...cached.observations);
          allCatalog.push(...cached.catalog);
        }
      }
    }

    allHealth.push(...getDisabledAndWithheldSourceHealth(now.toISOString()));

    if (allObservations.length === 0 && existing) {
      // Never clobber a valid last-known-good snapshot with an empty fetch
      writeJsonAtomic(paths.radarHealthPath, allHealth);
      return {
        snapshot: { ...existing, sources: allHealth },
        refreshed: false,
        fromCache: true,
        warnings: [...warnings, 'No live observations obtained; retained last-known-good snapshot.'],
      };
    }

    const snapshotId = `radar-${now.toISOString().replace(/[:.]/g, '-')}`;
    const snapshot = buildRadarSnapshot({
      snapshotId,
      createdAt: now.toISOString(),
      synthetic: false,
      sources: allHealth,
      observations: allObservations,
      catalog: allCatalog,
    });

    // Atomic publish: write versioned snapshot first, then latest pointer, then history line
    writeJsonAtomic(path.join(paths.radarSnapshotsDir, `${snapshotId}.json`), snapshot);
    writeJsonAtomic(paths.radarLatestPath, snapshot);
    writeJsonAtomic(paths.radarHealthPath, allHealth);
    pruneDirectoryOldest(paths.radarSnapshotsDir, MAX_RETAINED_SCORED_SNAPSHOTS);

    const leadersSummary: RadarHistoryPoint['leaders'] = {};
    for (const cap of CAPABILITIES) {
      const top = snapshot.capabilityLeaders[cap]?.[0];
      if (top) {
        leadersSummary[cap] = {
          key: top.key,
          displayName: top.displayName,
          lab: top.lab,
          score: top.score,
          uncertainty: top.uncertainty,
        };
      }
    }

    const historyPoint: RadarHistoryPoint = {
      snapshotId,
      timestamp: snapshot.createdAt,
      synthetic: false,
      sourcesOk: allHealth.filter((s) => s.status === 'ok' || s.status === 'not_modified').length,
      totalObservations: snapshot.totalObservations,
      leaders: leadersSummary,
    };
    appendJsonLine(paths.radarHistoryPath, historyPoint);

    return {
      snapshot,
      refreshed: true,
      fromCache: false,
      warnings,
    };
  });
}

/**
 * Deterministic minimized synthetic radar fixture for offline unit tests, CI,
 * and `--mock` demos ONLY. Explicitly marked `synthetic: true` so it is never
 * mistaken for live leaderboard data.
 */
export function buildSyntheticTestRadarSnapshot(nowIso = '2026-12-25T00:00:00.000Z'): RadarSnapshot {
  const obs: Observation[] = [
    // Anthropic Claude Opus 5.6 (strong agentic_coding, frontend_webdev, writing)
    {
      id: 'syn-1',
      sourceId: 'epoch',
      upstreamBenchmarkId: 'swe-bench-verified',
      benchmarkName: 'SWE-bench Verified (synthetic fixture)',
      harness: 'synthetic-fixture',
      rawModelLabel: 'claude-opus-5-6_high',
      canonicalModelId: 'anthropic/claude-opus-5.6',
      lab: 'Anthropic',
      effort: 'high',
      capability: 'agentic_coding',
      relevanceWeight: 1,
      rawScore: 0.84,
      unit: 'fraction',
      direction: 'higher_is_better',
      baseline: 0,
      ceiling: 1,
      observedDate: '2026-12-21',
      retrievedAt: nowIso,
      sourceUrl: 'https://epoch.ai/benchmarks',
    },
    {
      id: 'syn-2',
      sourceId: 'livebench',
      upstreamBenchmarkId: 'livebench-design',
      benchmarkName: 'LiveBench Design (synthetic fixture)',
      harness: 'synthetic-fixture',
      rawModelLabel: 'claude-opus-5.6-high',
      canonicalModelId: 'anthropic/claude-opus-5.6',
      lab: 'Anthropic',
      effort: 'high',
      capability: 'frontend_webdev',
      relevanceWeight: 0.95,
      rawScore: 89.5,
      unit: 'percent',
      direction: 'higher_is_better',
      baseline: 0,
      ceiling: 100,
      observedDate: '2026-12-16',
      retrievedAt: nowIso,
      sourceUrl: 'https://livebench.ai/',
    },
    {
      id: 'syn-3',
      sourceId: 'openlm',
      upstreamBenchmarkId: 'openlm-arena-elo',
      benchmarkName: 'OpenLM Arena+ Elo (synthetic fixture)',
      harness: 'synthetic-fixture',
      rawModelLabel: 'Claude Opus 5.6',
      canonicalModelId: 'anthropic/claude-opus-5.6',
      lab: 'Anthropic',
      effort: 'high',
      capability: 'writing',
      relevanceWeight: 0.8,
      rawScore: 1550,
      unit: 'elo',
      direction: 'higher_is_better',
      observedDate: '2026-12-21',
      retrievedAt: nowIso,
      sourceUrl: 'https://openlm.ai/chatbot-arena/',
    },
    // OpenAI GPT-6.3 Astra (strong algorithmic_coding, math, reasoning)
    {
      id: 'syn-4',
      sourceId: 'epoch',
      upstreamBenchmarkId: 'frontiercode',
      benchmarkName: 'FrontierCode (synthetic fixture)',
      harness: 'synthetic-fixture',
      rawModelLabel: 'gpt-6.3-astra_high',
      canonicalModelId: 'openai/gpt-6.3-astra',
      lab: 'OpenAI',
      effort: 'high',
      capability: 'algorithmic_coding',
      relevanceWeight: 1,
      rawScore: 0.88,
      unit: 'fraction',
      direction: 'higher_is_better',
      baseline: 0,
      ceiling: 1,
      observedDate: '2026-12-18',
      retrievedAt: nowIso,
      sourceUrl: 'https://epoch.ai/benchmarks',
    },
    {
      id: 'syn-5',
      sourceId: 'epoch',
      upstreamBenchmarkId: 'frontiermath-t1-3-v2',
      benchmarkName: 'FrontierMath v2 (synthetic fixture)',
      harness: 'synthetic-fixture',
      rawModelLabel: 'gpt-6.3-astra_high',
      canonicalModelId: 'openai/gpt-6.3-astra',
      lab: 'OpenAI',
      effort: 'high',
      capability: 'math',
      relevanceWeight: 1,
      rawScore: 0.79,
      unit: 'fraction',
      direction: 'higher_is_better',
      baseline: 0,
      ceiling: 0.95,
      observedDate: '2026-12-18',
      retrievedAt: nowIso,
      sourceUrl: 'https://epoch.ai/benchmarks',
    },
    {
      id: 'syn-6',
      sourceId: 'epoch',
      upstreamBenchmarkId: 'arc-agi-2',
      benchmarkName: 'ARC-AGI-2 (synthetic fixture)',
      harness: 'synthetic-fixture',
      rawModelLabel: 'gpt-6.3-astra_high',
      canonicalModelId: 'openai/gpt-6.3-astra',
      lab: 'OpenAI',
      effort: 'high',
      capability: 'reasoning',
      relevanceWeight: 1,
      rawScore: 0.83,
      unit: 'fraction',
      direction: 'higher_is_better',
      baseline: 0,
      ceiling: 1,
      observedDate: '2026-12-18',
      retrievedAt: nowIso,
      sourceUrl: 'https://epoch.ai/benchmarks',
    },
    // Google DeepMind Gemini 4 Neon (strong research, science, vision_spatial, long_context)
    {
      id: 'syn-7',
      sourceId: 'epoch',
      upstreamBenchmarkId: 'deepresearchbench',
      benchmarkName: 'DeepResearch Bench (synthetic fixture)',
      harness: 'synthetic-fixture',
      rawModelLabel: 'gemini-4-neon_high',
      canonicalModelId: 'google/gemini-4-neon',
      lab: 'Google DeepMind',
      effort: 'high',
      capability: 'research',
      relevanceWeight: 1,
      rawScore: 0.86,
      unit: 'fraction',
      direction: 'higher_is_better',
      baseline: 0,
      ceiling: 1,
      observedDate: '2026-12-19',
      retrievedAt: nowIso,
      sourceUrl: 'https://epoch.ai/benchmarks',
    },
    {
      id: 'syn-8',
      sourceId: 'epoch',
      upstreamBenchmarkId: 'gpqa-diamond',
      benchmarkName: 'GPQA Diamond (synthetic fixture)',
      harness: 'synthetic-fixture',
      rawModelLabel: 'gemini-4-neon_high',
      canonicalModelId: 'google/gemini-4-neon',
      lab: 'Google DeepMind',
      effort: 'high',
      capability: 'science',
      relevanceWeight: 1,
      rawScore: 0.93,
      unit: 'fraction',
      direction: 'higher_is_better',
      baseline: 0.25,
      ceiling: 0.97,
      observedDate: '2026-12-19',
      retrievedAt: nowIso,
      sourceUrl: 'https://epoch.ai/benchmarks',
    },
    {
      id: 'syn-9',
      sourceId: 'epoch',
      upstreamBenchmarkId: 'spatialviz-bench',
      benchmarkName: 'SpatialViz Bench (synthetic fixture)',
      harness: 'synthetic-fixture',
      rawModelLabel: 'gemini-4-neon_high',
      canonicalModelId: 'google/gemini-4-neon',
      lab: 'Google DeepMind',
      effort: 'high',
      capability: 'vision_spatial',
      relevanceWeight: 0.95,
      rawScore: 0.85,
      unit: 'fraction',
      direction: 'higher_is_better',
      baseline: 0,
      ceiling: 1,
      observedDate: '2026-12-19',
      retrievedAt: nowIso,
      sourceUrl: 'https://epoch.ai/benchmarks',
    },
    {
      id: 'syn-10',
      sourceId: 'epoch',
      upstreamBenchmarkId: 'swe-bench-verified',
      benchmarkName: 'SWE-bench Verified (synthetic fixture)',
      harness: 'synthetic-fixture',
      rawModelLabel: 'gemini-4-neon_high',
      canonicalModelId: 'google/gemini-4-neon',
      lab: 'Google DeepMind',
      effort: 'high',
      capability: 'agentic_coding',
      relevanceWeight: 1,
      rawScore: 0.80,
      unit: 'fraction',
      direction: 'higher_is_better',
      baseline: 0,
      ceiling: 1,
      observedDate: '2026-12-19',
      retrievedAt: nowIso,
      sourceUrl: 'https://epoch.ai/benchmarks',
    },
    {
      id: 'syn-11',
      sourceId: 'livebench',
      upstreamBenchmarkId: 'livebench-design',
      benchmarkName: 'LiveBench Design (synthetic fixture)',
      harness: 'synthetic-fixture',
      rawModelLabel: 'gpt-6.3-astra-high',
      canonicalModelId: 'openai/gpt-6.3-astra',
      lab: 'OpenAI',
      effort: 'high',
      capability: 'frontend_webdev',
      relevanceWeight: 0.95,
      rawScore: 84.0,
      unit: 'percent',
      direction: 'higher_is_better',
      baseline: 0,
      ceiling: 100,
      observedDate: '2026-12-16',
      retrievedAt: nowIso,
      sourceUrl: 'https://livebench.ai/',
    },
  ];

  return buildRadarSnapshot({
    snapshotId: 'radar-synthetic-fixture',
    createdAt: nowIso,
    synthetic: true,
    sources: [
      {
        sourceId: 'synthetic-fixture',
        name: 'Minimized Synthetic Test Fixture (NOT live data)',
        kind: 'scores',
        url: 'https://epoch.ai/benchmarks',
        license: 'MIT (synthetic fixture for offline tests)',
        attribution: 'Conclave offline test fixture',
        status: 'ok',
        lastAttemptAt: nowIso,
        lastSuccessAt: nowIso,
        lastValidDataDate: '2026-12-21',
        observationCount: obs.length,
        catalogCount: 0,
        parserVersion: '1.0.0',
      },
    ],
    observations: obs,
    catalog: [],
  });
}

export function getCapabilityList(): readonly Capability[] {
  return CAPABILITIES;
}
