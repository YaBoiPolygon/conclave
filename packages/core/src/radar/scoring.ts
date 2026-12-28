import {
  CAPABILITIES,
  type Capability,
  type CapabilityScore,
  type CatalogEntry,
  type EffortLevel,
  type ModelRadarProfile,
  type Observation,
  type RadarSnapshot,
  type ScoreContribution,
  type SourceHealth,
  type UnresolvedAlias,
} from '../types.js';
import { describeCanonicalModel, makeProfileKey, resolveModelIdentity } from './identity.js';

export interface ScoringConfig {
  priorMean: number;
  priorStrength: number;
  priorStd: number;
  freshnessHalfLifeDays: number;
  saturationThreshold: number;
  saturationDiscount: number;
  eloReference: number;
  eloScale: number;
}

export const DEFAULT_SCORING_CONFIG: ScoringConfig = {
  priorMean: 50,
  priorStrength: 2.5,
  priorStd: 16,
  freshnessHalfLifeDays: 270,
  saturationThreshold: 97,
  saturationDiscount: 0.65,
  eloReference: 1200,
  eloScale: 250,
};

const SOURCE_AUTHORITY_RANK: Record<string, number> = {
  epoch: 100,
  livebench: 95,
  swebench: 95,
  tbench: 90,
  openlm: 80,
  seal: 80,
  artificial_analysis: 85,
};

export function normalizeObservationScore(
  obs: Observation,
  cfg: ScoringConfig = DEFAULT_SCORING_CONFIG,
): number {
  const { rawScore, unit, direction } = obs;
  let score: number;

  if (unit === 'elo') {
    // Fixed reference logistic mapping centered at 1200 -> 50, 1550 -> ~94.3, 1820 -> ~99.3
    const z = (rawScore - cfg.eloReference) / cfg.eloScale;
    score = 50 + 50 * Math.tanh(z);
  } else if (unit === 'eci') {
    const base = obs.baseline ?? 100;
    const ceil = obs.ceiling ?? 200;
    score = ((rawScore - base) / Math.max(1, ceil - base)) * 100;
  } else if (unit === 'scale_10') {
    const base = obs.baseline ?? 0;
    const ceil = obs.ceiling ?? 10;
    score = ((rawScore - base) / Math.max(0.01, ceil - base)) * 100;
  } else if (unit === 'percent') {
    const base = (obs.baseline ?? 0) <= 1 && (obs.baseline ?? 0) > 0 ? (obs.baseline ?? 0) * 100 : (obs.baseline ?? 0);
    const ceil = (obs.ceiling ?? 100) <= 1 ? (obs.ceiling ?? 1) * 100 : (obs.ceiling ?? 100);
    score = ((rawScore - base) / Math.max(1, ceil - base)) * 100;
  } else if (unit === 'fraction') {
    const base = obs.baseline ?? 0;
    const ceil = obs.ceiling ?? 1;
    score = ((rawScore - base) / Math.max(0.01, ceil - base)) * 100;
  } else {
    // latency / throughput fallback
    score = rawScore;
  }

  if (direction === 'lower_is_better') {
    score = 100 - score;
  }

  return Math.max(0, Math.min(100, Number(score.toFixed(4))));
}

/**
 * Deduplicate upstream benchmarks mirrored across multiple sites.
 * Keeps the highest-authority source (or newest observation on tie) for each
 * `(canonicalModelId, effort, upstreamBenchmarkId, capability, observedDateBucket)`.
 */
export function deduplicateObservations(observations: Observation[]): {
  kept: Observation[];
  deduplicatedCount: number;
} {
  const bestByKey = new Map<string, Observation>();
  let deduplicatedCount = 0;

  for (const obs of observations) {
    if (!obs.canonicalModelId) continue;
    const dateBucket = obs.observedDate ? obs.observedDate.slice(0, 7) : 'undated';
    const key = `${obs.canonicalModelId}|${obs.effort}|${obs.upstreamBenchmarkId}|${obs.capability}|${dateBucket}`;
    const existing = bestByKey.get(key);
    if (!existing) {
      bestByKey.set(key, obs);
      continue;
    }

    deduplicatedCount++;
    const existingAuth = SOURCE_AUTHORITY_RANK[existing.sourceId] ?? 50;
    const incomingAuth = SOURCE_AUTHORITY_RANK[obs.sourceId] ?? 50;
    const replace =
      incomingAuth > existingAuth ||
      (incomingAuth === existingAuth && (obs.observedDate ?? '') > (existing.observedDate ?? ''));
    if (replace) {
      bestByKey.set(key, obs);
    }
  }

  return { kept: [...bestByKey.values()], deduplicatedCount };
}

function computeAgeDays(observedDate: string | null, nowMs: number): number | null {
  if (!observedDate) return null;
  const ts = Date.parse(observedDate);
  if (Number.isNaN(ts)) return null;
  return Math.max(0, Math.round((nowMs - ts) / 86_400_000));
}

export function buildRadarSnapshot(params: {
  snapshotId: string;
  createdAt: string;
  synthetic?: boolean;
  sources: SourceHealth[];
  observations: Observation[];
  catalog: CatalogEntry[];
  config?: Partial<ScoringConfig>;
}): RadarSnapshot {
  const cfg: ScoringConfig = { ...DEFAULT_SCORING_CONFIG, ...params.config };
  const nowMs = Date.parse(params.createdAt);

  // Collect unresolved aliases transparently
  const unresolvedMap = new Map<string, UnresolvedAlias>();
  for (const obs of params.observations) {
    if (obs.canonicalModelId) continue;
    const k = `${obs.sourceId}::${obs.rawModelLabel}`;
    const existing = unresolvedMap.get(k);
    if (existing) {
      existing.observationCount += 1;
    } else {
      const probe = resolveModelIdentity(obs.rawModelLabel, { labHint: obs.lab });
      unresolvedMap.set(k, {
        sourceId: obs.sourceId,
        rawLabel: obs.rawModelLabel,
        labHint: obs.lab,
        suggestedCanonicalId: probe.suggestedCanonicalId,
        similarity: probe.similarity,
        observationCount: 1,
      });
    }
  }

  const { kept, deduplicatedCount } = deduplicateObservations(params.observations);

  // Measure benchmark ceiling saturation across observations per upstreamBenchmarkId
  const benchmarkMaxNorm = new Map<string, number>();
  for (const obs of kept) {
    const norm = normalizeObservationScore(obs, cfg);
    const prev = benchmarkMaxNorm.get(obs.upstreamBenchmarkId) ?? 0;
    if (norm > prev) benchmarkMaxNorm.set(obs.upstreamBenchmarkId, norm);
  }

  // Group kept observations by profile key (canonicalModelId@effort)
  const grouped = new Map<string, { canonicalModelId: string; effort: EffortLevel; observations: Observation[] }>();
  for (const obs of kept) {
    if (!obs.canonicalModelId) continue;
    const key = makeProfileKey(obs.canonicalModelId, obs.effort);
    let bucket = grouped.get(key);
    if (!bucket) {
      bucket = { canonicalModelId: obs.canonicalModelId, effort: obs.effort, observations: [] };
      grouped.set(key, bucket);
    }
    bucket.observations.push(obs);
  }

  const models: ModelRadarProfile[] = [];

  for (const [key, bucket] of grouped.entries()) {
    const meta = describeCanonicalModel(bucket.canonicalModelId);
    const displayName = meta?.displayName ?? bucket.canonicalModelId;
    const lab = meta?.lab ?? bucket.observations[0]?.lab ?? 'Unknown';
    const release = meta?.release ?? 'unknown';

    const byCap = new Map<Capability, Observation[]>();
    for (const obs of bucket.observations) {
      const list = byCap.get(obs.capability) ?? [];
      list.push(obs);
      byCap.set(obs.capability, list);
    }

    const capabilities: Record<string, CapabilityScore> = {};
    let overallWeightedSum = 0;
    let overallWeightDenom = 0;
    let overallVarSum = 0;
    const sourcesPresent = new Set<string>();
    let latestDate: string | null = null;

    for (const cap of CAPABILITIES) {
      const obsList = byCap.get(cap) ?? [];
      const contributions: ScoreContribution[] = [];
      let wSum = 0;
      let wySum = 0;
      let capLatest: string | null = null;

      for (const obs of obsList) {
        sourcesPresent.add(obs.sourceId);
        const norm = normalizeObservationScore(obs, cfg);
        const ageDays = computeAgeDays(obs.observedDate, nowMs);
        const freshness =
          ageDays !== null ? Math.pow(0.5, ageDays / cfg.freshnessHalfLifeDays) : 0.75;
        const benchMax = benchmarkMaxNorm.get(obs.upstreamBenchmarkId) ?? 0;
        const satFactor = benchMax >= cfg.saturationThreshold ? cfg.saturationDiscount : 1.0;
        const stderrFactor = obs.stderr && obs.stderr > 0 ? 1 / (1 + obs.stderr * 4) : 1.0;
        const effWeight = Number(
          Math.max(0.05, obs.relevanceWeight * freshness * satFactor * stderrFactor).toFixed(4),
        );

        wSum += effWeight;
        wySum += effWeight * norm;

        if (obs.observedDate && (!capLatest || obs.observedDate > capLatest)) {
          capLatest = obs.observedDate;
        }
        if (obs.observedDate && (!latestDate || obs.observedDate > latestDate)) {
          latestDate = obs.observedDate;
        }

        contributions.push({
          observationId: obs.id,
          sourceId: obs.sourceId,
          benchmarkName: obs.benchmarkName,
          harness: obs.harness,
          rawScore: obs.rawScore,
          normalizedScore: Number(norm.toFixed(2)),
          effectiveWeight: effWeight,
          ageDays,
          observedDate: obs.observedDate,
        });
      }

      const shrunkScore = (wySum + cfg.priorStrength * cfg.priorMean) / (wSum + cfg.priorStrength);
      const observedCoverage = Number((wSum / (wSum + cfg.priorStrength)).toFixed(3));
      const imputedContribution = Number((1 - observedCoverage).toFixed(3));

      // Dispersion across observed signals + prior uncertainty shrinking with effective sample mass
      let weightedSqDiff = 0;
      if (contributions.length > 1 && wSum > 0) {
        const obsMean = wySum / wSum;
        for (const c of contributions) {
          weightedSqDiff += c.effectiveWeight * Math.pow(c.normalizedScore - obsMean, 2);
        }
      }
      const obsVar = wSum > 0 ? weightedSqDiff / Math.max(1, wSum) : 0;
      const priorVar = Math.pow(cfg.priorStd, 2) / (1 + wSum);
      const uncertainty = Number(Math.min(35, Math.sqrt(obsVar / Math.max(1, contributions.length) + priorVar)).toFixed(2));

      capabilities[cap] = {
        capability: cap,
        score: Number(shrunkScore.toFixed(2)),
        uncertainty,
        observedCoverage,
        imputedContribution,
        observationCount: contributions.length,
        effectiveWeightSum: Number(wSum.toFixed(3)),
        latestObservedDate: capLatest,
        contributions: contributions.sort((a, b) => b.effectiveWeight - a.effectiveWeight),
      };

      if (contributions.length > 0) {
        overallWeightedSum += shrunkScore * observedCoverage;
        overallWeightDenom += observedCoverage;
        overallVarSum += Math.pow(uncertainty * observedCoverage, 2);
      }
    }

    const overallScore =
      overallWeightDenom > 0 ? Number((overallWeightedSum / overallWeightDenom).toFixed(2)) : cfg.priorMean;
    const overallUncertainty =
      overallWeightDenom > 0
        ? Number((Math.sqrt(overallVarSum) / overallWeightDenom).toFixed(2))
        : cfg.priorStd;

    models.push({
      key,
      canonicalModelId: bucket.canonicalModelId,
      displayName,
      lab,
      release,
      effort: bucket.effort,
      provisional: false,
      overallScore,
      overallUncertainty,
      sourcesPresent: [...sourcesPresent].sort(),
      observationCount: bucket.observations.length,
      latestObservedDate: latestDate,
      capabilities,
    });
  }

  models.sort((a, b) => b.overallScore - a.overallScore);

  const capabilityLeaders: RadarSnapshot['capabilityLeaders'] = {};
  for (const cap of CAPABILITIES) {
    const ranked = models
      .map((m) => {
        const cs = m.capabilities[cap];
        if (!cs || cs.observationCount === 0) return null;
        return {
          key: m.key,
          canonicalModelId: m.canonicalModelId,
          displayName: m.displayName,
          lab: m.lab,
          effort: m.effort,
          score: cs.score,
          uncertainty: cs.uncertainty,
          observedCoverage: cs.observedCoverage,
          observationCount: cs.observationCount,
          latestObservedDate: cs.latestObservedDate,
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null)
      .sort((a, b) => (b.score - 0.35 * b.uncertainty) - (a.score - 0.35 * a.uncertainty))
      .slice(0, 12);

    capabilityLeaders[cap] = ranked;
  }

  return {
    schemaVersion: '1.0.0',
    snapshotId: params.snapshotId,
    createdAt: params.createdAt,
    synthetic: params.synthetic ?? false,
    sources: params.sources,
    models,
    catalog: params.catalog,
    unresolvedAliases: [...unresolvedMap.values()]
      .sort((a, b) => b.observationCount - a.observationCount)
      .slice(0, 120),
    deduplicatedCount,
    totalObservations: kept.length,
    capabilityLeaders,
  };
}

/**
 * Look up a model's score for a capability vector, falling back across effort
 * variants ONLY within the exact same canonical release (with explicit penalty
 * and uncertainty boost when exact effort is unobserved). Never crosses releases.
 */
export function scoreModelForVector(
  snapshot: RadarSnapshot,
  canonicalModelId: string,
  requestedEffort: EffortLevel,
  weights: Record<string, number>,
): {
  weightedScore: number;
  uncertainty: number;
  observedCoverage: number;
  matchedKey: string | null;
  effortMismatch: boolean;
} {
  const exactKey = makeProfileKey(canonicalModelId, requestedEffort);
  let profile = snapshot.models.find((m) => m.key === exactKey) ?? null;
  let effortMismatch = false;

  if (!profile) {
    // Only consider profiles of the EXACT same canonicalModelId (never cross releases!)
    const sameRelease = snapshot.models
      .filter((m) => m.canonicalModelId === canonicalModelId)
      .sort((a, b) => b.observationCount - a.observationCount);
    if (sameRelease.length > 0) {
      profile = sameRelease[0]!;
      effortMismatch = profile.effort !== requestedEffort;
    }
  }

  const entries = Object.entries(weights).filter(([, w]) => w > 0);
  const totalW = entries.reduce((acc, [, w]) => acc + w, 0) || 1;

  if (!profile) {
    return {
      weightedScore: DEFAULT_SCORING_CONFIG.priorMean,
      uncertainty: DEFAULT_SCORING_CONFIG.priorStd,
      observedCoverage: 0,
      matchedKey: null,
      effortMismatch: false,
    };
  }

  let scoreSum = 0;
  let uncSum = 0;
  let covSum = 0;

  const capMap = profile.capabilities as Record<string, CapabilityScore | undefined>;
  for (const [cap, w] of entries) {
    const cs = capMap[cap];
    const s = cs ? cs.score : DEFAULT_SCORING_CONFIG.priorMean;
    const u = cs ? cs.uncertainty : DEFAULT_SCORING_CONFIG.priorStd;
    const cov = cs ? cs.observedCoverage : 0;
    scoreSum += (w / totalW) * s;
    uncSum += (w / totalW) * u;
    covSum += (w / totalW) * cov;
  }

  // Slight uncertainty penalty when effort differs from exact observation
  const adjustedUnc = effortMismatch ? Math.min(35, uncSum + 2.5) : uncSum;

  return {
    weightedScore: Number(scoreSum.toFixed(2)),
    uncertainty: Number(adjustedUnc.toFixed(2)),
    observedCoverage: Number(covSum.toFixed(3)),
    matchedKey: profile.key,
    effortMismatch,
  };
}

const EFFORT_POSITION: Partial<Record<EffortLevel, number>> = { none: 0, low: 1, medium: 2, high: 3, xhigh: 4, max: 5 };

/** How much an observation made at one effort says about another. */
export function effortRelevance(observed: EffortLevel, requested: EffortLevel): number {
  if (observed === requested) return 1;
  const a = EFFORT_POSITION[observed];
  const b = EFFORT_POSITION[requested];
  // Leaderboards that omit the effort usually ran the vendor's default or better.
  if (a === undefined || b === undefined) return 0.7;
  return Math.pow(0.65, Math.abs(a - b));
}

export interface PooledScore {
  score: number;
  uncertainty: number;
  coverage: number;
  observationCount: number;
  latestObservedDate: string | null;
  topEvidence: Array<{ benchmark: string; sourceId: string; rawScore: number; observedDate: string | null; effort: EffortLevel }>;
}

/**
 * Score one release at one effort for a weighted capability vector, pooling
 * every observation of that release across efforts with a distance discount.
 *
 * Looking up only the exact-effort profile made sparse profiles shrink to the
 * prior and lose to the same model's better-covered ones (audit A9).
 */
export function scorePooled(
  snapshot: RadarSnapshot | null,
  canonicalModelId: string | null,
  requestedEffort: EffortLevel,
  weights: Record<string, number>,
  cfg: ScoringConfig = DEFAULT_SCORING_CONFIG,
): PooledScore {
  const entries = Object.entries(weights).filter(([, w]) => w > 0);
  const totalW = entries.reduce((acc, [, w]) => acc + w, 0) || 1;
  const profiles =
    snapshot && canonicalModelId ? snapshot.models.filter((m) => m.canonicalModelId === canonicalModelId) : [];

  let score = 0;
  let variance = 0;
  let coverage = 0;
  let observationCount = 0;
  let latest: string | null = null;
  const evidence: Array<PooledScore['topEvidence'][number] & { w: number }> = [];

  for (const [cap, weight] of entries) {
    // One benchmark run at five efforts is one signal seen five times, so each
    // benchmark contributes a single effort-weighted mean, not five votes.
    const byBenchmark = new Map<string, { w: number; wy: number; maxW: number }>();
    for (const profile of profiles) {
      const cs = (profile.capabilities as Record<string, CapabilityScore | undefined>)[cap];
      if (!cs) continue;
      const relevance = effortRelevance(profile.effort, requestedEffort);
      for (const c of cs.contributions) {
        const w = c.effectiveWeight * relevance;
        const key = `${c.sourceId}|${c.benchmarkName}`;
        const cell = byBenchmark.get(key) ?? { w: 0, wy: 0, maxW: 0 };
        cell.w += w;
        cell.wy += w * c.normalizedScore;
        cell.maxW = Math.max(cell.maxW, w);
        byBenchmark.set(key, cell);
        observationCount++;
        if (c.observedDate && (!latest || c.observedDate > latest)) latest = c.observedDate;
        evidence.push({
          benchmark: c.benchmarkName,
          sourceId: c.sourceId,
          rawScore: c.rawScore,
          observedDate: c.observedDate,
          effort: profile.effort,
          w: w * (weight / totalW),
        });
      }
    }
    let wSum = 0;
    let wySum = 0;
    for (const cell of byBenchmark.values()) {
      wSum += cell.maxW;
      wySum += cell.maxW * (cell.wy / cell.w);
    }
    const mean = (wySum + cfg.priorStrength * cfg.priorMean) / (wSum + cfg.priorStrength);
    let spread = 0;
    if (byBenchmark.size > 1) {
      const m = wySum / wSum;
      for (const cell of byBenchmark.values()) spread += cell.maxW * (cell.wy / cell.w - m) ** 2;
      spread /= wSum * byBenchmark.size;
    }
    const share = weight / totalW;
    score += share * mean;
    // Capabilities of one model are correlated, so errors add linearly.
    variance += share * Math.sqrt(cfg.priorStd ** 2 / (1 + wSum) + spread);
    coverage += share * (wSum / (wSum + cfg.priorStrength));
  }

  const seen = new Set<string>();
  const topEvidence = evidence
    .sort((a, b) => b.w - a.w)
    .filter((e) => (seen.has(e.benchmark) ? false : (seen.add(e.benchmark), true)))
    .slice(0, 3)
    .map(({ w: _w, ...rest }) => rest);

  return {
    score: Number(score.toFixed(2)),
    uncertainty: Number(Math.min(35, variance).toFixed(2)),
    coverage: Number(coverage.toFixed(3)),
    observationCount,
    latestObservedDate: latest,
    topEvidence,
  };
}
