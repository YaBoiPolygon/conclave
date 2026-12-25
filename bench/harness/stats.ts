export interface BenchTaskResult {
  taskId: string;
  title: string;
  taskClass: string;
  systemId: string;
  provenance: 'live' | 'replay' | 'mock';
  passed: boolean;
  score: number; // [0, 1]
  callsUsed: number;
  totalTokens: number;
  wallMs: number;
  modelsUsed: string[];
  summary: string;
  runId?: string;
}

export interface BenchSystemSummary {
  systemId: string;
  label: string;
  tasksRun: number;
  tasksPassed: number;
  passRate: number;
  wilsonLow: number;
  wilsonHigh: number;
  meanScore: number;
  meanCalls: number;
  meanTokens: number;
  meanWallMs: number;
  totalCalls: number;
}

export interface PairwiseComparison {
  baselineId: string;
  teamWins: number;
  ties: number;
  teamLosses: number;
  meanDelta: number;
  ciLow: number;
  ciHigh: number;
  smallSampleNote: string | null;
}

export interface BenchSuiteManifest {
  schemaVersion: '1.0.0';
  suiteId: string;
  createdAt: string;
  gitSha: string;
  provenance: 'live' | 'replay' | 'mock';
  radarSnapshotId: string;
  taskHashes: Record<string, string>;
  notes: string[];
  systems: BenchSystemSummary[];
  pairwiseVsTeam: PairwiseComparison[];
  results: BenchTaskResult[];
}

export function wilsonInterval(successes: number, total: number, z = 1.959963984540054): { low: number; high: number } {
  if (total <= 0) return { low: 0, high: 0 };
  const p = successes / total;
  const z2 = z * z;
  const denom = 1 + z2 / total;
  const center = (p + z2 / (2 * total)) / denom;
  const half = (z * Math.sqrt((p * (1 - p) + z2 / (4 * total)) / total)) / denom;
  return {
    low: Number(Math.max(0, center - half).toFixed(4)),
    high: Number(Math.min(1, center + half).toFixed(4)),
  };
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function pairedBootstrapMeanDelta(
  deltas: number[],
  resamples = 4000,
  seed = 20261225,
): { meanDelta: number; ciLow: number; ciHigh: number } {
  if (deltas.length === 0) return { meanDelta: 0, ciLow: 0, ciHigh: 0 };
  const meanDelta = deltas.reduce((s, d) => s + d, 0) / deltas.length;
  if (deltas.length === 1) {
    return {
      meanDelta: Number(meanDelta.toFixed(4)),
      ciLow: Number(meanDelta.toFixed(4)),
      ciHigh: Number(meanDelta.toFixed(4)),
    };
  }
  const rand = mulberry32(seed);
  const means: number[] = [];
  for (let r = 0; r < resamples; r++) {
    let sum = 0;
    for (let i = 0; i < deltas.length; i++) {
      sum += deltas[Math.floor(rand() * deltas.length)]!;
    }
    means.push(sum / deltas.length);
  }
  means.sort((a, b) => a - b);
  const lowIdx = Math.floor(0.025 * (resamples - 1));
  const highIdx = Math.floor(0.975 * (resamples - 1));
  return {
    meanDelta: Number(meanDelta.toFixed(4)),
    ciLow: Number(means[lowIdx]!.toFixed(4)),
    ciHigh: Number(means[highIdx]!.toFixed(4)),
  };
}

export function aggregateSystemSummaries(
  results: BenchTaskResult[],
  labels: Record<string, string>,
): BenchSystemSummary[] {
  const bySystem = new Map<string, BenchTaskResult[]>();
  for (const r of results) {
    const arr = bySystem.get(r.systemId) ?? [];
    arr.push(r);
    bySystem.set(r.systemId, arr);
  }
  const summaries: BenchSystemSummary[] = [];
  for (const [systemId, list] of bySystem.entries()) {
    const tasksRun = list.length;
    const tasksPassed = list.filter((r) => r.passed).length;
    const passRate = tasksRun > 0 ? tasksPassed / tasksRun : 0;
    const ci = wilsonInterval(tasksPassed, tasksRun);
    const meanScore = tasksRun > 0 ? list.reduce((s, r) => s + r.score, 0) / tasksRun : 0;
    const totalCalls = list.reduce((s, r) => s + r.callsUsed, 0);
    const meanCalls = tasksRun > 0 ? totalCalls / tasksRun : 0;
    const meanTokens = tasksRun > 0 ? list.reduce((s, r) => s + r.totalTokens, 0) / tasksRun : 0;
    const meanWallMs = tasksRun > 0 ? list.reduce((s, r) => s + r.wallMs, 0) / tasksRun : 0;
    summaries.push({
      systemId,
      label: labels[systemId] ?? systemId,
      tasksRun,
      tasksPassed,
      passRate: Number(passRate.toFixed(4)),
      wilsonLow: ci.low,
      wilsonHigh: ci.high,
      meanScore: Number(meanScore.toFixed(4)),
      meanCalls: Number(meanCalls.toFixed(2)),
      meanTokens: Math.round(meanTokens),
      meanWallMs: Math.round(meanWallMs),
      totalCalls,
    });
  }
  return summaries;
}

export function computePairwiseVsTeam(
  results: BenchTaskResult[],
  teamSystemId = 'conclave_team',
): PairwiseComparison[] {
  const teamByTask = new Map<string, BenchTaskResult>();
  const baselineIds = new Set<string>();
  for (const r of results) {
    if (r.systemId === teamSystemId) teamByTask.set(r.taskId, r);
    else baselineIds.add(r.systemId);
  }

  const comparisons: PairwiseComparison[] = [];
  for (const baselineId of baselineIds) {
    let teamWins = 0;
    let ties = 0;
    let teamLosses = 0;
    const deltas: number[] = [];

    for (const r of results) {
      if (r.systemId !== baselineId) continue;
      const team = teamByTask.get(r.taskId);
      if (!team) continue;
      const delta = team.score - r.score;
      deltas.push(delta);
      if (delta > 1e-4) teamWins++;
      else if (delta < -1e-4) teamLosses++;
      else ties++;
    }

    const boot = pairedBootstrapMeanDelta(deltas);
    comparisons.push({
      baselineId,
      teamWins,
      ties,
      teamLosses,
      meanDelta: boot.meanDelta,
      ciLow: boot.ciLow,
      ciHigh: boot.ciHigh,
      smallSampleNote:
        deltas.length < 8
          ? `Pilot sample size n=${deltas.length} (<8); bootstrap CI is directional only, not definitive significance.`
          : null,
    });
  }
  return comparisons;
}
