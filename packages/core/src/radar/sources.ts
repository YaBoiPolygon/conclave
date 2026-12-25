import { sha256Hex } from '../storage.js';
import type {
  BenchmarkUnit,
  Capability,
  CatalogEntry,
  Observation,
  SourceHealth,
} from '../types.js';
import { parseCsvObjects } from './csv.js';
import { safeRadarFetch } from './http.js';
import { inferLabFromLabel, resolveModelIdentity } from './identity.js';
import { extractZipEntry, listZipEntries } from './zip.js';

export interface SourceFetchResult {
  health: SourceHealth;
  observations: Observation[];
  catalog: CatalogEntry[];
  rawBytes?: Buffer;
  rawExtension?: string;
}

export interface SourceContext {
  previousHealth?: SourceHealth | null;
  fetchImpl?: typeof fetch;
  now?: Date;
}

interface EpochFileMapping {
  file: string;
  upstreamBenchmarkId: string;
  benchmarkName: string;
  capability: Capability;
  relevanceWeight: number;
  unit: BenchmarkUnit;
  scoreColumns: string[];
  baseline?: number;
  ceiling?: number;
}

/**
 * Data-driven mapping from Epoch AI Benchmarking Hub CSVs into Conclave's
 * 16-dimension capability taxonomy. Every upstream benchmark ID is preserved so
 * mirrored leaderboards (e.g. SWE-bench Verified, LiveBench, WebDev Arena)
 * deduplicate cleanly without double counting.
 */
export const EPOCH_CAPABILITY_MAPPINGS: EpochFileMapping[] = [
  // Agentic coding
  {
    file: 'swe_bench_verified.csv',
    upstreamBenchmarkId: 'swe-bench-verified',
    benchmarkName: 'SWE-bench Verified',
    capability: 'agentic_coding',
    relevanceWeight: 1.0,
    unit: 'fraction',
    scoreColumns: ['Best score (across scorers)', 'mean_score', 'Score'],
    baseline: 0,
    ceiling: 1,
  },
  {
    file: 'terminalbench_external.csv',
    upstreamBenchmarkId: 'terminal-bench',
    benchmarkName: 'Terminal-Bench',
    capability: 'agentic_coding',
    relevanceWeight: 0.95,
    unit: 'fraction',
    scoreColumns: ['Best score (across scorers)', 'mean_score', 'Score', 'Accuracy'],
    baseline: 0,
    ceiling: 1,
  },
  {
    file: 'frontierswe_external.csv',
    upstreamBenchmarkId: 'frontierswe',
    benchmarkName: 'FrontierSWE',
    capability: 'agentic_coding',
    relevanceWeight: 0.9,
    unit: 'fraction',
    scoreColumns: ['Best score (across scorers)', 'mean_score', 'Score'],
    baseline: 0,
    ceiling: 1,
  },
  {
    file: 'cursorbench_external.csv',
    upstreamBenchmarkId: 'cursorbench',
    benchmarkName: 'CursorBench',
    capability: 'agentic_coding',
    relevanceWeight: 0.85,
    unit: 'fraction',
    scoreColumns: ['Best score (across scorers)', 'mean_score', 'Score'],
    baseline: 0,
    ceiling: 1,
  },
  {
    file: 'deepswe_external.csv',
    upstreamBenchmarkId: 'deepswe',
    benchmarkName: 'DeepSWE',
    capability: 'agentic_coding',
    relevanceWeight: 0.85,
    unit: 'fraction',
    scoreColumns: ['Best score (across scorers)', 'mean_score', 'Score'],
    baseline: 0,
    ceiling: 1,
  },

  // Algorithmic coding
  {
    file: 'aider_polyglot_external.csv',
    upstreamBenchmarkId: 'aider-polyglot',
    benchmarkName: 'Aider Polyglot',
    capability: 'algorithmic_coding',
    relevanceWeight: 0.95,
    unit: 'fraction',
    scoreColumns: ['Percent correct', 'Best score (across scorers)', 'mean_score', 'Score'],
    baseline: 0,
    ceiling: 1,
  },
  {
    file: 'frontiercode_external.csv',
    upstreamBenchmarkId: 'frontiercode',
    benchmarkName: 'FrontierCode',
    capability: 'algorithmic_coding',
    relevanceWeight: 1.0,
    unit: 'fraction',
    scoreColumns: ['Best score (across scorers)', 'mean_score', 'Score'],
    baseline: 0,
    ceiling: 1,
  },
  {
    file: 'algotune_external.csv',
    upstreamBenchmarkId: 'algotune',
    benchmarkName: 'AlgoTune',
    capability: 'algorithmic_coding',
    relevanceWeight: 0.85,
    unit: 'fraction',
    scoreColumns: ['Best score (across scorers)', 'mean_score', 'Score'],
    baseline: 0,
    ceiling: 1,
  },
  {
    file: 'mirrorcode.csv',
    upstreamBenchmarkId: 'mirrorcode',
    benchmarkName: 'MirrorCode',
    capability: 'algorithmic_coding',
    relevanceWeight: 0.85,
    unit: 'fraction',
    scoreColumns: ['Best score (across scorers)', 'mean_score', 'Score'],
    baseline: 0,
    ceiling: 1,
  },

  // Frontend / WebDev
  {
    file: 'webdev_arena_external.csv',
    upstreamBenchmarkId: 'webdev-arena',
    benchmarkName: 'WebDev Arena',
    capability: 'frontend_webdev',
    relevanceWeight: 1.0,
    unit: 'elo',
    scoreColumns: ['Arena Score', 'Score', 'Elo'],
  },

  // Math
  {
    file: 'frontiermath_tiers_1_3_v2.csv',
    upstreamBenchmarkId: 'frontiermath-t1-3-v2',
    benchmarkName: 'FrontierMath Tiers 1-3 v2',
    capability: 'math',
    relevanceWeight: 1.0,
    unit: 'fraction',
    scoreColumns: ['Best score (across scorers)', 'mean_score'],
    baseline: 0,
    ceiling: 0.95,
  },
  {
    file: 'frontiermath_tier_4_v2.csv',
    upstreamBenchmarkId: 'frontiermath-t4-v2',
    benchmarkName: 'FrontierMath Tier 4 v2',
    capability: 'math',
    relevanceWeight: 0.95,
    unit: 'fraction',
    scoreColumns: ['Best score (across scorers)', 'mean_score'],
    baseline: 0,
    ceiling: 1.0,
  },
  {
    file: 'otis_mock_aime_2024_2025.csv',
    upstreamBenchmarkId: 'otis-mock-aime',
    benchmarkName: 'OTIS Mock AIME',
    capability: 'math',
    relevanceWeight: 0.8,
    unit: 'fraction',
    scoreColumns: ['Best score (across scorers)', 'mean_score'],
    baseline: 0.001,
    ceiling: 1.0,
  },
  {
    file: 'proofbench_external.csv',
    upstreamBenchmarkId: 'proofbench',
    benchmarkName: 'ProofBench',
    capability: 'math',
    relevanceWeight: 0.85,
    unit: 'fraction',
    scoreColumns: ['Best score (across scorers)', 'mean_score', 'Score'],
    baseline: 0,
    ceiling: 1,
  },

  // Reasoning
  {
    file: 'arc_agi_2_external.csv',
    upstreamBenchmarkId: 'arc-agi-2',
    benchmarkName: 'ARC-AGI-2',
    capability: 'reasoning',
    relevanceWeight: 1.0,
    unit: 'fraction',
    scoreColumns: ['Best score (across scorers)', 'mean_score', 'Score'],
    baseline: 0,
    ceiling: 1,
  },
  {
    file: 'hle_external.csv',
    upstreamBenchmarkId: 'hle',
    benchmarkName: "Humanity's Last Exam",
    capability: 'reasoning',
    relevanceWeight: 0.95,
    unit: 'fraction',
    scoreColumns: ['Best score (across scorers)', 'mean_score', 'Score', 'Accuracy'],
    baseline: 0,
    ceiling: 1,
  },
  {
    file: 'simplebench_external.csv',
    upstreamBenchmarkId: 'simplebench',
    benchmarkName: 'SimpleBench',
    capability: 'reasoning',
    relevanceWeight: 0.75,
    unit: 'fraction',
    scoreColumns: ['Best score (across scorers)', 'mean_score', 'Score'],
    baseline: 0.167,
    ceiling: 1,
  },

  // Science
  {
    file: 'gpqa_diamond.csv',
    upstreamBenchmarkId: 'gpqa-diamond',
    benchmarkName: 'GPQA Diamond',
    capability: 'science',
    relevanceWeight: 1.0,
    unit: 'fraction',
    scoreColumns: ['Best score (across scorers)', 'mean_score'],
    baseline: 0.25,
    ceiling: 0.97,
  },
  {
    file: 'scicode_external.csv',
    upstreamBenchmarkId: 'scicode',
    benchmarkName: 'SciCode',
    capability: 'science',
    relevanceWeight: 0.85,
    unit: 'fraction',
    scoreColumns: ['Best score (across scorers)', 'mean_score', 'Score'],
    baseline: 0,
    ceiling: 1,
  },

  // Research & Factuality
  {
    file: 'deepresearchbench_external.csv',
    upstreamBenchmarkId: 'deepresearchbench',
    benchmarkName: 'DeepResearch Bench',
    capability: 'research',
    relevanceWeight: 1.0,
    unit: 'fraction',
    scoreColumns: ['Best score (across scorers)', 'mean_score', 'Score', 'Overall'],
    baseline: 0,
    ceiling: 1,
  },
  {
    file: 'simpleqa_verified.csv',
    upstreamBenchmarkId: 'simpleqa-verified',
    benchmarkName: 'SimpleQA Verified',
    capability: 'factuality',
    relevanceWeight: 1.0,
    unit: 'fraction',
    scoreColumns: ['Best score (across scorers)', 'mean_score', 'Score'],
    baseline: 0,
    ceiling: 1,
  },

  // Writing
  {
    file: 'lech_mazur_writing_external.csv',
    upstreamBenchmarkId: 'lech-mazur-writing-v1',
    benchmarkName: 'Lech Mazur Writing v1',
    capability: 'writing',
    relevanceWeight: 0.9,
    unit: 'scale_10',
    scoreColumns: ['Mean score', 'Score'],
    baseline: 0,
    ceiling: 10,
  },

  // Long context
  {
    file: 'fictionlivebench_external.csv',
    upstreamBenchmarkId: 'fictionlivebench',
    benchmarkName: 'Fiction.liveBench',
    capability: 'long_context',
    relevanceWeight: 0.9,
    unit: 'fraction',
    scoreColumns: ['Best score (across scorers)', 'mean_score', 'Score'],
    baseline: 0,
    ceiling: 1,
  },

  // Tool use / OS agents
  {
    file: 'osworld_2_external.csv',
    upstreamBenchmarkId: 'osworld-2',
    benchmarkName: 'OSWorld-2',
    capability: 'tool_use',
    relevanceWeight: 0.95,
    unit: 'fraction',
    scoreColumns: ['Best score (across scorers)', 'mean_score', 'Score'],
    baseline: 0,
    ceiling: 1,
  },
  {
    file: 'the_agent_company_external.csv',
    upstreamBenchmarkId: 'the-agent-company',
    benchmarkName: 'TheAgentCompany',
    capability: 'tool_use',
    relevanceWeight: 0.85,
    unit: 'fraction',
    scoreColumns: ['Best score (across scorers)', 'mean_score', 'Score'],
    baseline: 0,
    ceiling: 1,
  },

  // Vision / Spatial & 3D/CAD
  {
    file: 'spatialviz_bench_external.csv',
    upstreamBenchmarkId: 'spatialviz-bench',
    benchmarkName: 'SpatialViz Bench',
    capability: 'vision_spatial',
    relevanceWeight: 0.95,
    unit: 'fraction',
    scoreColumns: ['Best score (across scorers)', 'mean_score', 'Score'],
    baseline: 0,
    ceiling: 1,
  },
  {
    file: 'mindcube_external.csv',
    upstreamBenchmarkId: 'mindcube',
    benchmarkName: 'MindCube',
    capability: 'vision_spatial',
    relevanceWeight: 0.85,
    unit: 'fraction',
    scoreColumns: ['Best score (across scorers)', 'mean_score', 'Score'],
    baseline: 0,
    ceiling: 1,
  },
  {
    file: 'cad_eval_external.csv',
    upstreamBenchmarkId: 'cad-eval',
    benchmarkName: 'CAD Eval',
    capability: 'cad_3d',
    relevanceWeight: 1.0,
    unit: 'fraction',
    scoreColumns: ['Overall pass (%)', 'Best score (across scorers)', 'mean_score', 'Score'],
    baseline: 0,
    ceiling: 1,
  },
  {
    file: 'blueprint_bench_2_external.csv',
    upstreamBenchmarkId: 'blueprint-bench-2',
    benchmarkName: 'BlueprintBench 2',
    capability: 'cad_3d',
    relevanceWeight: 0.9,
    unit: 'fraction',
    scoreColumns: ['Best score (across scorers)', 'mean_score', 'Score'],
    baseline: 0,
    ceiling: 1,
  },
];

function parseNumeric(val: string | undefined): number | null {
  if (!val) return null;
  const cleaned = val.replace(/[%$,\s]/g, '');
  if (!cleaned) return null;
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : null;
}

function normalizeIsoDate(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) return trimmed.slice(0, 10);
  if (/^\d{8}$/.test(trimmed)) {
    return `${trimmed.slice(0, 4)}-${trimmed.slice(4, 6)}-${trimmed.slice(6, 8)}`;
  }
  const parsed = Date.parse(trimmed);
  if (!Number.isNaN(parsed)) return new Date(parsed).toISOString().slice(0, 10);
  return null;
}

function maxDate(dates: Array<string | null>): string | null {
  const valid = dates.filter((d): d is string => Boolean(d)).sort();
  return valid.length > 0 ? valid[valid.length - 1]! : null;
}

function findScoreColumn(row: Record<string, string>, candidates: string[]): { value: number; column: string } | null {
  for (const col of candidates) {
    if (col in row) {
      const n = parseNumeric(row[col]);
      if (n !== null) return { value: n, column: col };
    }
  }
  // Fallback: look for any column containing "score", "pass", "accuracy", "resolved", "elo"
  for (const [k, v] of Object.entries(row)) {
    if (/(?:^|\b)(score|mean_score|accuracy|pass|resolved|overall|elo|rate)(?:\b|$)/i.test(k) && !/ci|low|high|stderr|notes|link|source/i.test(k)) {
      const n = parseNumeric(v);
      if (n !== null) return { value: n, column: k };
    }
  }
  return null;
}

export function parseEpochZipBuffer(buf: Buffer, retrievedAt: string): {
  observations: Observation[];
  latestDate: string | null;
} {
  const entries = listZipEntries(buf, {
    maxEntries: 200,
    maxTotalUncompressedBytes: 64 * 1024 * 1024,
    maxSingleEntryBytes: 12 * 1024 * 1024,
  });
  const byName = new Map(entries.map((e) => [e.name, e]));

  // Parse benchmark_metadata.csv for authoritative baselines/ceilings/score_column
  const metaMap = new Map<string, { scoreColumn?: string; baseline?: number; ceiling?: number; scale?: number }>();
  const metaEntry = byName.get('benchmark_metadata.csv');
  if (metaEntry) {
    const metaRows = parseCsvObjects(extractZipEntry(buf, metaEntry).toString('utf8'));
    for (const r of metaRows) {
      const sf = r.source_file;
      if (!sf) continue;
      metaMap.set(sf, {
        scoreColumn: r.score_column || undefined,
        baseline: parseNumeric(r.random_baseline) ?? undefined,
        ceiling: parseNumeric(r.score_ceiling) ?? undefined,
        scale: parseNumeric(r.scale) ?? undefined,
      });
    }
  }

  const observations: Observation[] = [];
  const dates: Array<string | null> = [];

  for (const mapping of EPOCH_CAPABILITY_MAPPINGS) {
    const entry = byName.get(mapping.file);
    if (!entry) continue;
    const csvText = extractZipEntry(buf, entry).toString('utf8');
    const rows = parseCsvObjects(csvText);
    const meta = metaMap.get(mapping.file);
    const scoreCols = meta?.scoreColumn ? [meta.scoreColumn, ...mapping.scoreColumns] : mapping.scoreColumns;

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i]!;
      const rawLabel = row['Model version'] || row['Model'] || row['model'] || row['Name'];
      if (!rawLabel) continue;
      const found = findScoreColumn(row, scoreCols);
      if (!found) continue;

      let unit: BenchmarkUnit = mapping.unit;
      const rawScore = found.value;
      // Auto-detect percentage-scaled fractions (e.g. 82.5 vs 0.825)
      if (unit === 'fraction' && rawScore > 1.05 && rawScore <= 100) {
        unit = 'percent';
      } else if (unit === 'fraction' && rawScore > 100) {
        // Likely Elo or non-fraction metric; skip misclassified values rather than corrupting normalization
        continue;
      }

      const observedDate =
        normalizeIsoDate(row['Started at']) ??
        normalizeIsoDate(row['Last updated']) ??
        normalizeIsoDate(row['Release date']) ??
        normalizeIsoDate(row['Date']);
      dates.push(observedDate);

      const resolved = resolveModelIdentity(rawLabel, { labHint: row['Organization'] });
      const stderr = parseNumeric(row['stderr']);
      const ciLow = parseNumeric(row['95% CI Low']);
      const ciHigh = parseNumeric(row['95% CI High']);
      const sampleCount = parseNumeric(row['Total tasks'] ?? row['Votes']);

      observations.push({
        id: `epoch:${mapping.upstreamBenchmarkId}:${i}:${sha256Hex(`${rawLabel}:${rawScore}:${observedDate ?? ''}`).slice(0, 10)}`,
        sourceId: 'epoch',
        upstreamBenchmarkId: mapping.upstreamBenchmarkId,
        benchmarkName: mapping.benchmarkName,
        harness: 'epoch-hub',
        rawModelLabel: rawLabel,
        canonicalModelId: resolved.canonicalId,
        lab: resolved.lab,
        effort: resolved.effort,
        capability: mapping.capability,
        relevanceWeight: mapping.relevanceWeight,
        rawScore,
        unit,
        direction: 'higher_is_better',
        baseline: meta?.baseline ?? mapping.baseline ?? null,
        ceiling: meta?.ceiling ?? mapping.ceiling ?? null,
        sampleCount: sampleCount !== null && sampleCount > 0 ? Math.round(sampleCount) : null,
        stderr,
        ciLow,
        ciHigh,
        observedDate,
        retrievedAt,
        sourceUrl: 'https://epoch.ai/benchmarks',
      });
    }
  }

  // Also ingest Epoch Capabilities Index (ECI) for general reliability/reasoning baseline signal
  const eciEntry = byName.get('epoch_capabilities_index/eci_scores.csv');
  if (eciEntry) {
    const eciRows = parseCsvObjects(extractZipEntry(buf, eciEntry).toString('utf8'));
    for (let i = 0; i < eciRows.length; i++) {
      const row = eciRows[i]!;
      const rawLabel = row['Display name'] || row['Model'];
      const eci = parseNumeric(row['eci']);
      if (!rawLabel || eci === null) continue;
      const observedDate = normalizeIsoDate(row['date']);
      dates.push(observedDate);
      const resolved = resolveModelIdentity(rawLabel, { labHint: row['Organization'] });
      observations.push({
        id: `epoch:eci:${i}:${sha256Hex(`${rawLabel}:${eci}`).slice(0, 10)}`,
        sourceId: 'epoch',
        upstreamBenchmarkId: 'epoch-eci',
        benchmarkName: 'Epoch Capabilities Index (ECI)',
        harness: 'epoch-eci',
        rawModelLabel: rawLabel,
        canonicalModelId: resolved.canonicalId,
        lab: resolved.lab,
        effort: resolved.effort,
        capability: 'reasoning',
        relevanceWeight: 0.65,
        rawScore: eci,
        unit: 'eci',
        direction: 'higher_is_better',
        baseline: 100,
        ceiling: 200,
        ciLow: parseNumeric(row['eci_ci_low']),
        ciHigh: parseNumeric(row['eci_ci_high']),
        observedDate,
        retrievedAt,
        sourceUrl: 'https://epoch.ai/benchmarks',
      });
    }
  }

  return { observations, latestDate: maxDate(dates) };
}

export async function fetchEpochSource(ctx: SourceContext = {}): Promise<SourceFetchResult> {
  const now = (ctx.now ?? new Date()).toISOString();
  const baseHealth: SourceHealth = {
    sourceId: 'epoch',
    name: 'Epoch AI Benchmarking Hub',
    kind: 'scores',
    url: 'https://epoch.ai/data/benchmark_data.zip',
    license: 'CC BY 4.0',
    attribution: 'Epoch AI, Capabilities & benchmarking (epoch.ai/benchmarks)',
    status: 'ok',
    lastAttemptAt: now,
    lastSuccessAt: ctx.previousHealth?.lastSuccessAt ?? null,
    lastValidDataDate: ctx.previousHealth?.lastValidDataDate ?? null,
    observationCount: ctx.previousHealth?.observationCount ?? 0,
    catalogCount: 0,
    etag: ctx.previousHealth?.etag ?? null,
    lastModified: ctx.previousHealth?.lastModified ?? null,
    parserVersion: '1.0.0',
  };

  try {
    const res = await safeRadarFetch(baseHealth.url, {
      etag: ctx.previousHealth?.etag,
      lastModified: ctx.previousHealth?.lastModified,
      maxBytes: 20 * 1024 * 1024,
      timeoutMs: 30_000,
      fetchImpl: ctx.fetchImpl,
    });

    if (res.notModified) {
      return {
        health: { ...baseHealth, status: 'not_modified', lastSuccessAt: now },
        observations: [],
        catalog: [],
      };
    }
    if (res.rateLimited) {
      return {
        health: {
          ...baseHealth,
          status: 'rate_limited',
          backoffUntil: new Date(Date.now() + (res.retryAfterSeconds ?? 300) * 1000).toISOString(),
          degradedReason: `HTTP 429; retry after ${res.retryAfterSeconds ?? 300}s`,
        },
        observations: [],
        catalog: [],
      };
    }
    if (res.status !== 200) {
      return {
        health: { ...baseHealth, status: 'error', degradedReason: `HTTP ${res.status}` },
        observations: [],
        catalog: [],
      };
    }

    const parsed = parseEpochZipBuffer(res.body, now);
    if (parsed.observations.length < 20) {
      return {
        health: {
          ...baseHealth,
          status: 'degraded',
          degradedReason: `Implausibly low Epoch observation count (${parsed.observations.length}); preserving prior state`,
        },
        observations: [],
        catalog: [],
      };
    }

    return {
      health: {
        ...baseHealth,
        status: 'ok',
        lastSuccessAt: now,
        lastValidDataDate: parsed.latestDate,
        observationCount: parsed.observations.length,
        etag: res.etag ?? baseHealth.etag,
        lastModified: res.lastModified ?? baseHealth.lastModified,
        rawSnapshotSha256: sha256Hex(res.body),
        degradedReason: null,
      },
      observations: parsed.observations,
      catalog: [],
      rawBytes: res.body,
      rawExtension: 'zip',
    };
  } catch (err) {
    return {
      health: {
        ...baseHealth,
        status: 'error',
        degradedReason: err instanceof Error ? err.message : String(err),
      },
      observations: [],
      catalog: [],
    };
  }
}

export function discoverLiveBenchReleasesFromJs(jsText: string): string[] {
  const matches = [...jsText.matchAll(/\b(202[4-9](?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01]))\b/g)].map(
    (m) => m[1]!,
  );
  return [...new Set(matches)].sort();
}

const LIVEBENCH_COL_TO_CAP: Record<string, { capability: Capability; relevance: number; label: string }> = {
  long_agentic: { capability: 'agentic_coding', relevance: 0.9, label: 'LiveBench Long Agentic' },
  coding: { capability: 'algorithmic_coding', relevance: 0.95, label: 'LiveBench Coding' },
  reasoning: { capability: 'reasoning', relevance: 0.9, label: 'LiveBench Reasoning' },
  math: { capability: 'math', relevance: 0.9, label: 'LiveBench Math' },
  data_analysis: { capability: 'research', relevance: 0.8, label: 'LiveBench Data Analysis' },
  research: { capability: 'research', relevance: 0.95, label: 'LiveBench Research' },
  design: { capability: 'frontend_webdev', relevance: 0.9, label: 'LiveBench Design' },
  browser: { capability: 'tool_use', relevance: 0.9, label: 'LiveBench Browser' },
  language: { capability: 'writing', relevance: 0.8, label: 'LiveBench Language' },
  if: { capability: 'instruction_following', relevance: 0.95, label: 'LiveBench Instruction Following' },
};

export function parseLiveBenchCsv(
  csvText: string,
  releaseId: string,
  retrievedAt: string,
): Observation[] {
  const rows = parseCsvObjects(csvText);
  const isoDate = normalizeIsoDate(releaseId);
  const observations: Observation[] = [];

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    const rawLabel = row.model || row.Model;
    if (!rawLabel) continue;
    const resolved = resolveModelIdentity(rawLabel);

    for (const [col, val] of Object.entries(row)) {
      if (col === 'model' || col === 'Model') continue;
      const mapping = LIVEBENCH_COL_TO_CAP[col.toLowerCase()];
      if (!mapping) continue;
      const score = parseNumeric(val);
      if (score === null) continue;

      observations.push({
        id: `livebench:${releaseId}:${col}:${i}:${sha256Hex(`${rawLabel}:${score}`).slice(0, 8)}`,
        sourceId: 'livebench',
        upstreamBenchmarkId: `livebench-${col.toLowerCase()}`,
        benchmarkName: mapping.label,
        benchmarkRevision: releaseId,
        harness: `livebench-v2-${releaseId}`,
        rawModelLabel: rawLabel,
        canonicalModelId: resolved.canonicalId,
        lab: resolved.lab,
        effort: resolved.effort,
        capability: mapping.capability,
        relevanceWeight: mapping.relevance,
        rawScore: score,
        unit: 'percent',
        direction: 'higher_is_better',
        baseline: 0,
        ceiling: 100,
        observedDate: isoDate,
        retrievedAt,
        sourceUrl: `https://livebench.ai/data/${releaseId}/table.csv`,
      });
    }
  }

  return observations;
}

export async function fetchLiveBenchSource(ctx: SourceContext = {}): Promise<SourceFetchResult> {
  const now = (ctx.now ?? new Date()).toISOString();
  const baseHealth: SourceHealth = {
    sourceId: 'livebench',
    name: 'LiveBench v2',
    kind: 'scores',
    url: 'https://livebench.ai/',
    license: 'Public leaderboard data (Abacus.AI / LiveBench)',
    attribution: 'LiveBench (livebench.ai)',
    status: 'ok',
    lastAttemptAt: now,
    lastSuccessAt: ctx.previousHealth?.lastSuccessAt ?? null,
    lastValidDataDate: ctx.previousHealth?.lastValidDataDate ?? null,
    observationCount: ctx.previousHealth?.observationCount ?? 0,
    catalogCount: 0,
    parserVersion: '1.0.0',
  };

  try {
    let releaseId = '20261216';
    const indexRes = await safeRadarFetch('https://livebench.ai/', {
      maxBytes: 2 * 1024 * 1024,
      fetchImpl: ctx.fetchImpl,
    });
    if (indexRes.rateLimited) {
      return {
        health: {
          ...baseHealth,
          status: 'rate_limited',
          backoffUntil: new Date(Date.now() + (indexRes.retryAfterSeconds ?? 300) * 1000).toISOString(),
          degradedReason: 'HTTP 429 on LiveBench index',
        },
        observations: [],
        catalog: [],
      };
    }

    if (indexRes.status === 200) {
      const html = indexRes.body.toString('utf8');
      const assetMatch = html.match(/src="(\.?\/static\/js\/main\.[^"]+\.js)"/);
      if (assetMatch?.[1]) {
        const assetUrl = new URL(assetMatch[1], 'https://livebench.ai/').toString();
        const jsRes = await safeRadarFetch(assetUrl, {
          maxBytes: 6 * 1024 * 1024,
          fetchImpl: ctx.fetchImpl,
        });
        if (jsRes.status === 200) {
          const releases = discoverLiveBenchReleasesFromJs(jsRes.body.toString('utf8'));
          if (releases.length > 0) {
            releaseId = releases[releases.length - 1]!;
          }
        }
      }
    }

    const csvUrl = `https://livebench.ai/data/${releaseId}/table.csv`;
    const csvRes = await safeRadarFetch(csvUrl, {
      etag: ctx.previousHealth?.etag,
      lastModified: ctx.previousHealth?.lastModified,
      maxBytes: 4 * 1024 * 1024,
      fetchImpl: ctx.fetchImpl,
    });

    if (csvRes.notModified) {
      return {
        health: { ...baseHealth, url: csvUrl, status: 'not_modified', lastSuccessAt: now },
        observations: [],
        catalog: [],
      };
    }
    if (csvRes.status !== 200) {
      return {
        health: { ...baseHealth, url: csvUrl, status: 'error', degradedReason: `HTTP ${csvRes.status} fetching ${csvUrl}` },
        observations: [],
        catalog: [],
      };
    }

    const csvText = csvRes.body.toString('utf8');
    const observations = parseLiveBenchCsv(csvText, releaseId, now);
    if (observations.length < 5) {
      return {
        health: {
          ...baseHealth,
          url: csvUrl,
          status: 'degraded',
          degradedReason: `Unexpectedly few LiveBench observations (${observations.length})`,
        },
        observations: [],
        catalog: [],
      };
    }

    return {
      health: {
        ...baseHealth,
        url: csvUrl,
        status: 'ok',
        lastSuccessAt: now,
        lastValidDataDate: normalizeIsoDate(releaseId),
        observationCount: observations.length,
        etag: csvRes.etag ?? baseHealth.etag,
        lastModified: csvRes.lastModified ?? baseHealth.lastModified,
        rawSnapshotSha256: sha256Hex(csvRes.body),
        degradedReason: null,
      },
      observations,
      catalog: [],
      rawBytes: csvRes.body,
      rawExtension: 'csv',
    };
  } catch (err) {
    return {
      health: {
        ...baseHealth,
        status: 'error',
        degradedReason: err instanceof Error ? err.message : String(err),
      },
      observations: [],
      catalog: [],
    };
  }
}

export function parseOpenRouterCatalogJson(rawText: string, retrievedAt: string): CatalogEntry[] {
  const parsed = JSON.parse(rawText) as { data?: Array<Record<string, unknown>> };
  if (!Array.isArray(parsed.data)) {
    throw new Error('OpenRouter catalog missing data[] array');
  }
  const entries: CatalogEntry[] = [];
  for (const item of parsed.data) {
    const id = typeof item.id === 'string' ? item.id : null;
    if (!id) continue;
    const displayName = typeof item.name === 'string' ? item.name : id;
    const arch = (item.architecture ?? {}) as Record<string, unknown>;
    const inputModalities = Array.isArray(arch.input_modalities)
      ? arch.input_modalities.filter((x): x is string => typeof x === 'string')
      : ['text'];
    const outputModalities = Array.isArray(arch.output_modalities)
      ? arch.output_modalities.filter((x): x is string => typeof x === 'string')
      : ['text'];
    const supportedParams = Array.isArray(item.supported_parameters)
      ? item.supported_parameters.filter((x): x is string => typeof x === 'string')
      : [];
    const createdUnix = typeof item.created === 'number' ? item.created : null;
    const resolved = resolveModelIdentity(id);

    entries.push({
      sourceId: 'openrouter',
      externalId: id,
      canonicalModelId: resolved.canonicalId,
      displayName,
      lab: resolved.exactMatch ? resolved.lab : inferLabFromLabel(id),
      contextLength: typeof item.context_length === 'number' ? Math.round(item.context_length) : null,
      inputModalities,
      outputModalities,
      supportsTools: supportedParams.includes('tools'),
      supportsStructuredOutput:
        supportedParams.includes('structured_outputs') || supportedParams.includes('response_format'),
      supportsReasoning: supportedParams.includes('reasoning') || Boolean(item.reasoning),
      createdAt: createdUnix ? new Date(createdUnix * 1000).toISOString().slice(0, 10) : null,
      provisional: !resolved.exactMatch,
      retrievedAt,
    });
  }
  return entries;
}

export async function fetchOpenRouterCatalogSource(ctx: SourceContext = {}): Promise<SourceFetchResult> {
  const now = (ctx.now ?? new Date()).toISOString();
  const baseHealth: SourceHealth = {
    sourceId: 'openrouter',
    name: 'OpenRouter Model Discovery Catalog',
    kind: 'discovery',
    url: 'https://openrouter.ai/api/v1/models',
    license: 'Public catalog API metadata',
    attribution: 'OpenRouter Models API (openrouter.ai) — discovery only, excluded from quality scores',
    status: 'ok',
    lastAttemptAt: now,
    lastSuccessAt: ctx.previousHealth?.lastSuccessAt ?? null,
    lastValidDataDate: ctx.previousHealth?.lastValidDataDate ?? null,
    observationCount: 0,
    catalogCount: ctx.previousHealth?.catalogCount ?? 0,
    parserVersion: '1.0.0',
  };

  try {
    const res = await safeRadarFetch(baseHealth.url, {
      etag: ctx.previousHealth?.etag,
      lastModified: ctx.previousHealth?.lastModified,
      maxBytes: 10 * 1024 * 1024,
      fetchImpl: ctx.fetchImpl,
    });

    if (res.notModified) {
      return {
        health: { ...baseHealth, status: 'not_modified', lastSuccessAt: now },
        observations: [],
        catalog: [],
      };
    }
    if (res.rateLimited) {
      return {
        health: {
          ...baseHealth,
          status: 'rate_limited',
          backoffUntil: new Date(Date.now() + (res.retryAfterSeconds ?? 300) * 1000).toISOString(),
          degradedReason: 'HTTP 429 on OpenRouter catalog',
        },
        observations: [],
        catalog: [],
      };
    }
    if (res.status !== 200) {
      return {
        health: { ...baseHealth, status: 'error', degradedReason: `HTTP ${res.status}` },
        observations: [],
        catalog: [],
      };
    }

    const catalog = parseOpenRouterCatalogJson(res.body.toString('utf8'), now);
    if (catalog.length < 10) {
      return {
        health: {
          ...baseHealth,
          status: 'degraded',
          degradedReason: `Implausibly small OpenRouter catalog (${catalog.length})`,
        },
        observations: [],
        catalog: [],
      };
    }

    return {
      health: {
        ...baseHealth,
        status: 'ok',
        lastSuccessAt: now,
        lastValidDataDate: now.slice(0, 10),
        catalogCount: catalog.length,
        etag: res.etag ?? baseHealth.etag,
        lastModified: res.lastModified ?? baseHealth.lastModified,
        rawSnapshotSha256: sha256Hex(res.body),
        degradedReason: null,
      },
      observations: [],
      catalog,
      rawBytes: res.body,
      rawExtension: 'json',
    };
  } catch (err) {
    return {
      health: {
        ...baseHealth,
        status: 'error',
        degradedReason: err instanceof Error ? err.message : String(err),
      },
      observations: [],
      catalog: [],
    };
  }
}

export function parseSweBenchHtml(html: string, retrievedAt: string): {
  observations: Observation[];
  latestDate: string | null;
} {
  const match = html.match(/<script[^>]*id=["']leaderboard-data["'][^>]*>([\s\S]*?)<\/script>/i);
  if (!match?.[1]) {
    throw new Error('SWE-bench leaderboard-data JSON script block not found');
  }
  const boards = JSON.parse(match[1]) as Array<{
    name?: string;
    results?: Array<Record<string, unknown>>;
  }>;
  if (!Array.isArray(boards)) {
    throw new Error('SWE-bench leaderboard-data is not an array');
  }

  const observations: Observation[] = [];
  const dates: Array<string | null> = [];

  for (const board of boards) {
    const boardName = board.name ?? 'Unknown';
    const lowerBoard = boardName.toLowerCase();
    const results = Array.isArray(board.results) ? board.results : [];
    const relevance =
      lowerBoard === 'verified' ? 1.0 : lowerBoard === 'multimodal' ? 0.85 : lowerBoard === 'multilingual' ? 0.85 : 0.7;
    const capability: Capability = lowerBoard === 'multimodal' ? 'frontend_webdev' : 'agentic_coding';
    const upstreamId = `swe-bench-${lowerBoard.replace(/\s+/g, '-')}`;

    for (let i = 0; i < results.length; i++) {
      const item = results[i]!;
      const resolvedPct = typeof item.resolved === 'number' ? item.resolved : parseNumeric(String(item.resolved ?? ''));
      if (resolvedPct === null) continue;
      const modelLabel =
        (typeof item.model_display === 'string' && item.model_display.trim()) ||
        (typeof item.name === 'string' && item.name.trim()) ||
        null;
      if (!modelLabel) continue;

      const explicitEffort = typeof item.reasoning_effort === 'string' ? item.reasoning_effort : null;
      const labHint = typeof item.model_org === 'string' ? item.model_org : undefined;
      const harness =
        (typeof item.agent === 'string' && item.agent.trim()) ||
        (typeof item.name === 'string' && item.name.trim()) ||
        `swe-bench-${lowerBoard}`;
      const observedDate = normalizeIsoDate(typeof item.date === 'string' ? item.date : undefined);
      dates.push(observedDate);

      const identity = resolveModelIdentity(modelLabel, { explicitEffort, labHint });

      observations.push({
        id: `swebench:${lowerBoard}:${i}:${sha256Hex(`${modelLabel}:${harness}:${resolvedPct}`).slice(0, 10)}`,
        sourceId: 'swebench',
        upstreamBenchmarkId: upstreamId,
        benchmarkName: `SWE-bench ${boardName}`,
        harness,
        rawModelLabel: modelLabel,
        canonicalModelId: identity.canonicalId,
        lab: identity.lab,
        effort: identity.effort,
        capability,
        relevanceWeight: relevance,
        rawScore: resolvedPct,
        unit: 'percent',
        direction: 'higher_is_better',
        baseline: 0,
        ceiling: 100,
        observedDate,
        retrievedAt,
        sourceUrl: 'https://www.swebench.com/',
      });
    }
  }

  return { observations, latestDate: maxDate(dates) };
}

export async function fetchSweBenchSource(ctx: SourceContext = {}): Promise<SourceFetchResult> {
  const now = (ctx.now ?? new Date()).toISOString();
  const baseHealth: SourceHealth = {
    sourceId: 'swebench',
    name: 'SWE-bench Leaderboards',
    kind: 'scores',
    url: 'https://www.swebench.com/',
    license: 'MIT / Public SWE-bench leaderboard',
    attribution: 'Princeton NLP SWE-bench (swebench.com)',
    status: 'ok',
    lastAttemptAt: now,
    lastSuccessAt: ctx.previousHealth?.lastSuccessAt ?? null,
    lastValidDataDate: ctx.previousHealth?.lastValidDataDate ?? null,
    observationCount: ctx.previousHealth?.observationCount ?? 0,
    catalogCount: 0,
    parserVersion: '1.0.0',
  };

  try {
    const res = await safeRadarFetch(baseHealth.url, {
      etag: ctx.previousHealth?.etag,
      lastModified: ctx.previousHealth?.lastModified,
      maxBytes: 8 * 1024 * 1024,
      fetchImpl: ctx.fetchImpl,
    });
    if (res.notModified) {
      return { health: { ...baseHealth, status: 'not_modified', lastSuccessAt: now }, observations: [], catalog: [] };
    }
    if (res.rateLimited) {
      return {
        health: {
          ...baseHealth,
          status: 'rate_limited',
          backoffUntil: new Date(Date.now() + (res.retryAfterSeconds ?? 300) * 1000).toISOString(),
          degradedReason: 'HTTP 429 on SWE-bench',
        },
        observations: [],
        catalog: [],
      };
    }
    if (res.status !== 200) {
      return { health: { ...baseHealth, status: 'error', degradedReason: `HTTP ${res.status}` }, observations: [], catalog: [] };
    }

    const parsed = parseSweBenchHtml(res.body.toString('utf8'), now);
    if (parsed.observations.length < 10) {
      return {
        health: { ...baseHealth, status: 'degraded', degradedReason: `Only ${parsed.observations.length} SWE-bench rows parsed` },
        observations: [],
        catalog: [],
      };
    }

    return {
      health: {
        ...baseHealth,
        status: 'ok',
        lastSuccessAt: now,
        lastValidDataDate: parsed.latestDate,
        observationCount: parsed.observations.length,
        etag: res.etag ?? baseHealth.etag,
        lastModified: res.lastModified ?? baseHealth.lastModified,
        rawSnapshotSha256: sha256Hex(res.body),
        degradedReason: null,
      },
      observations: parsed.observations,
      catalog: [],
      rawBytes: res.body,
      rawExtension: 'html',
    };
  } catch (err) {
    return {
      health: { ...baseHealth, status: 'error', degradedReason: err instanceof Error ? err.message : String(err) },
      observations: [],
      catalog: [],
    };
  }
}

function stripHtmlTags(raw: string): string {
  return raw
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseOpenLmHtml(html: string, retrievedAt: string): Observation[] {
  const rowMatches = [...html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)];
  if (rowMatches.length < 2) return [];

  const headerCells = [...(rowMatches[0]![1]!.matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/gi))].map((m) =>
    stripHtmlTags(m[1]!).toLowerCase(),
  );
  const modelIdx = headerCells.findIndex((h) => h.includes('model'));
  const arenaIdx = headerCells.findIndex((h) => h.includes('arena') || h.includes('elo'));
  const codingIdx = headerCells.findIndex((h) => h.includes('coding'));
  const visionIdx = headerCells.findIndex((h) => h.includes('vision'));
  const arcIdx = headerCells.findIndex((h) => h.includes('arc'));
  const orgIdx = headerCells.findIndex((h) => h.includes('org'));

  if (modelIdx < 0) return [];
  const observations: Observation[] = [];
  const observedDate = retrievedAt.slice(0, 10);

  for (let i = 1; i < rowMatches.length; i++) {
    const cells = [...(rowMatches[i]![1]!.matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/gi))].map((m) =>
      stripHtmlTags(m[1]!),
    );
    const rawLabel = cells[modelIdx]?.replace(/^[🏆🥇🥈🥉#\d.\s]+/u, '').trim();
    if (!rawLabel || rawLabel.length < 2) continue;
    const labHint = orgIdx >= 0 ? cells[orgIdx] : undefined;
    const resolved = resolveModelIdentity(rawLabel, { labHint });

    const emit = (
      idx: number,
      upstreamId: string,
      benchName: string,
      capability: Capability,
      unit: BenchmarkUnit,
      relevance: number,
    ) => {
      if (idx < 0 || !cells[idx]) return;
      const val = parseNumeric(cells[idx]);
      if (val === null) return;
      if (unit === 'elo' && (val < 700 || val > 2500)) return;
      if (unit === 'percent' && (val < 0 || val > 100)) return;
      observations.push({
        id: `openlm:${upstreamId}:${i}:${sha256Hex(`${rawLabel}:${val}`).slice(0, 8)}`,
        sourceId: 'openlm',
        upstreamBenchmarkId: upstreamId,
        benchmarkName: benchName,
        harness: 'openlm-arena-plus',
        rawModelLabel: rawLabel,
        canonicalModelId: resolved.canonicalId,
        lab: resolved.lab,
        effort: resolved.effort,
        capability,
        relevanceWeight: relevance,
        rawScore: val,
        unit,
        direction: 'higher_is_better',
        observedDate,
        retrievedAt,
        sourceUrl: 'https://openlm.ai/chatbot-arena/',
      });
    };

    emit(arenaIdx, 'openlm-arena-elo', 'OpenLM Arena+ Elo', 'writing', 'elo', 0.75);
    emit(arenaIdx, 'openlm-arena-if-elo', 'OpenLM Arena+ Elo (IF)', 'instruction_following', 'elo', 0.7);
    emit(codingIdx, 'openlm-coding-elo', 'OpenLM Coding Elo', 'algorithmic_coding', 'elo', 0.85);
    emit(visionIdx, 'openlm-vision-elo', 'OpenLM Vision Elo', 'vision_spatial', 'elo', 0.85);
    emit(arcIdx, 'arc-agi-openlm', 'OpenLM ARC-AGI', 'reasoning', 'percent', 0.7);
  }

  return observations;
}

export async function fetchOpenLmSource(ctx: SourceContext = {}): Promise<SourceFetchResult> {
  const now = (ctx.now ?? new Date()).toISOString();
  const baseHealth: SourceHealth = {
    sourceId: 'openlm',
    name: 'OpenLM Chatbot Arena+',
    kind: 'scores',
    url: 'https://openlm.ai/chatbot-arena/',
    license: 'Public community leaderboard table',
    attribution: 'OpenLM Chatbot Arena+ (openlm.ai/chatbot-arena)',
    status: 'ok',
    lastAttemptAt: now,
    lastSuccessAt: ctx.previousHealth?.lastSuccessAt ?? null,
    lastValidDataDate: ctx.previousHealth?.lastValidDataDate ?? null,
    observationCount: ctx.previousHealth?.observationCount ?? 0,
    catalogCount: 0,
    parserVersion: '1.0.0',
  };

  try {
    const res = await safeRadarFetch(baseHealth.url, {
      etag: ctx.previousHealth?.etag,
      lastModified: ctx.previousHealth?.lastModified,
      maxBytes: 4 * 1024 * 1024,
      fetchImpl: ctx.fetchImpl,
    });
    if (res.notModified) {
      return { health: { ...baseHealth, status: 'not_modified', lastSuccessAt: now }, observations: [], catalog: [] };
    }
    if (res.status !== 200) {
      return { health: { ...baseHealth, status: 'error', degradedReason: `HTTP ${res.status}` }, observations: [], catalog: [] };
    }

    const observations = parseOpenLmHtml(res.body.toString('utf8'), now);
    if (observations.length < 5) {
      return {
        health: { ...baseHealth, status: 'degraded', degradedReason: `Parsed ${observations.length} OpenLM observations; preserving prior state` },
        observations: [],
        catalog: [],
      };
    }

    return {
      health: {
        ...baseHealth,
        status: 'ok',
        lastSuccessAt: now,
        lastValidDataDate: now.slice(0, 10),
        observationCount: observations.length,
        etag: res.etag ?? baseHealth.etag,
        lastModified: res.lastModified ?? baseHealth.lastModified,
        rawSnapshotSha256: sha256Hex(res.body),
        degradedReason: null,
      },
      observations,
      catalog: [],
      rawBytes: res.body,
      rawExtension: 'html',
    };
  } catch (err) {
    return {
      health: { ...baseHealth, status: 'error', degradedReason: err instanceof Error ? err.message : String(err) },
      observations: [],
      catalog: [],
    };
  }
}

export function getDisabledAndWithheldSourceHealth(nowIso: string): SourceHealth[] {
  const hasAaKey = Boolean(process.env.ARTIFICIAL_ANALYSIS_API_KEY);
  return [
    {
      sourceId: 'artificial_analysis',
      name: 'Artificial Analysis V2 API',
      kind: 'scores',
      url: 'https://artificialanalysis.ai/data-api/docs',
      license: 'Artificial Analysis Data API Terms (attribution required)',
      attribution: 'Artificial Analysis (artificialanalysis.ai)',
      status: hasAaKey ? 'degraded' : 'disabled',
      lastAttemptAt: nowIso,
      lastSuccessAt: null,
      lastValidDataDate: null,
      observationCount: 0,
      catalogCount: 0,
      degradedReason: hasAaKey
        ? 'API key set; optional V2 pull skipped in default free-source refresh'
        : 'Disabled: ARTIFICIAL_ANALYSIS_API_KEY not configured (free endpoint returned 401 without key)',
      parserVersion: '1.0.0',
    },
    {
      sourceId: 'lmarena',
      name: 'LMSYS / Arena Leaderboard',
      kind: 'scores',
      url: 'https://lmarena.ai/leaderboard',
      license: 'Withheld pending authorized public data feed',
      attribution: 'LMArena (withheld)',
      status: 'withheld',
      lastAttemptAt: nowIso,
      lastSuccessAt: null,
      lastValidDataDate: null,
      observationCount: 0,
      catalogCount: 0,
      degradedReason: 'Withheld: upstream returned HTTP 403; ingestion disabled unless authorized feed becomes available',
      parserVersion: '1.0.0',
    },
  ];
}
