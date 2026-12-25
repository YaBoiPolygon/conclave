export interface SourceHealth {
  sourceId: string;
  name: string;
  kind: 'scores' | 'discovery';
  url: string;
  license: string;
  attribution: string;
  status: string;
  lastAttemptAt: string | null;
  lastSuccessAt: string | null;
  lastValidDataDate: string | null;
  observationCount: number;
  catalogCount: number;
  degradedReason?: string | null;
}

export interface ScoreContribution {
  observationId: string;
  sourceId: string;
  benchmarkName: string;
  harness: string;
  rawScore: number;
  normalizedScore: number;
  effectiveWeight: number;
  ageDays: number | null;
  observedDate: string | null;
}

export interface CapabilityScore {
  capability: string;
  score: number;
  uncertainty: number;
  observedCoverage: number;
  imputedContribution: number;
  observationCount: number;
  effectiveWeightSum: number;
  latestObservedDate: string | null;
  contributions: ScoreContribution[];
}

export interface ModelRadarProfile {
  key: string;
  canonicalModelId: string;
  displayName: string;
  lab: string;
  release: string;
  effort: string;
  provisional: boolean;
  overallScore: number;
  overallUncertainty: number;
  sourcesPresent: string[];
  observationCount: number;
  latestObservedDate: string | null;
  capabilities: Record<string, CapabilityScore>;
}

export interface LeaderEntry {
  key: string;
  canonicalModelId: string;
  displayName: string;
  lab: string;
  effort: string;
  score: number;
  uncertainty: number;
  observedCoverage: number;
  observationCount: number;
  latestObservedDate: string | null;
}

export interface UnresolvedAlias {
  sourceId: string;
  rawLabel: string;
  labHint?: string;
  suggestedCanonicalId: string | null;
  similarity: number;
  observationCount: number;
}

export interface RadarSnapshot {
  schemaVersion: string;
  snapshotId: string;
  createdAt: string;
  synthetic: boolean;
  sources: SourceHealth[];
  models: ModelRadarProfile[];
  catalog: Array<{ externalId: string; displayName: string; lab: string; contextLength?: number | null }>;
  unresolvedAliases: UnresolvedAlias[];
  deduplicatedCount: number;
  totalObservations: number;
  capabilityLeaders: Record<string, LeaderEntry[]>;
}

export interface RadarHistoryResponse {
  points: Array<{
    snapshotId: string;
    timestamp: string;
    synthetic: boolean;
    sourcesOk: number;
    totalObservations: number;
    leaders: Record<string, { key: string; displayName: string; lab: string; score: number; uncertainty: number }>;
  }>;
  gaps: Array<{ from: string; to: string; gapHours: number }>;
}

export interface CandidateDecision {
  route: string;
  routeModelId: string;
  canonicalModelId: string;
  displayName: string;
  lab: string;
  effort: string;
  poolId: string;
  weightedScore: number;
  uncertainty: number;
  riskAdjustedUtility: number;
  observedCoverage: number;
  eligible: boolean;
  rejectionReason?: string | null;
  tieBreakNotes: string[];
}

export interface StageRouteDecision {
  stageId: string;
  radarSnapshotId: string;
  selected: CandidateDecision | null;
  runnersUp: CandidateDecision[];
  rejected: CandidateDecision[];
  diversityNote?: string | null;
  substitutionNote?: string | null;
  provisional: boolean;
}

export interface CritiqueFinding {
  id: string;
  severity: 'high' | 'medium' | 'low';
  category: string;
  location: string;
  evidence: string;
  checkableCorrection: string;
  disposition: string;
}

export interface StageNode {
  id: string;
  title: string;
  role: string;
  dependsOn: string[];
  capabilityWeights: Record<string, number>;
  requireDifferentLabFrom: string[];
  status: string;
  routeDecision?: StageRouteDecision | null;
  resolvedModelId?: string | null;
  durationMs?: number | null;
  usage?: { inputTokens: number; outputTokens: number; totalTokens: number } | null;
  outputSummary?: string | null;
  critiqueFindings?: CritiqueFinding[];
  errorMessage?: string | null;
}

export interface VerificationCheck {
  id: string;
  name: string;
  kind: string;
  passed: boolean;
  blocked: boolean;
  summary: string;
  durationMs: number;
  artifacts: string[];
}

export interface RunManifest {
  runId: string;
  createdAt: string;
  updatedAt: string;
  prompt: string;
  taskClass: string;
  deliverable: string;
  depth: 'quick' | 'standard' | 'max';
  mode: 'live' | 'replay' | 'mock' | 'dry-run';
  status: string;
  radarSnapshotId: string;
  radarSynthetic: boolean;
  maxCalls: number;
  callsUsed: number;
  repairRoundsUsed: number;
  stages: StageNode[];
  verificationChecks: VerificationCheck[];
  workspaceDir?: string | null;
  materializedFiles: string[];
  artifacts: string[];
  finalOutput?: string | null;
  errorSummary?: string | null;
}

export interface RunEvent {
  seq: number;
  runId: string;
  timestamp: string;
  type: string;
  stageId?: string;
  payload: Record<string, unknown>;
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

export interface BenchTaskResult {
  taskId: string;
  title: string;
  taskClass: string;
  systemId: string;
  provenance: 'live' | 'replay' | 'mock';
  passed: boolean;
  score: number;
  callsUsed: number;
  totalTokens: number;
  wallMs: number;
  modelsUsed: string[];
  summary: string;
  runId?: string;
}

export interface BenchSuiteManifest {
  suiteId: string;
  createdAt: string;
  provenance: 'live' | 'replay' | 'mock';
  radarSnapshotId: string;
  notes: string[];
  systems: BenchSystemSummary[];
  pairwiseVsTeam: Array<{
    baselineId: string;
    teamWins: number;
    ties: number;
    teamLosses: number;
    meanDelta: number;
    ciLow: number;
    ciHigh: number;
  }>;
  results: BenchTaskResult[];
}

export interface HealthInfo {
  ok: boolean;
  version: string;
  offlineOnly: boolean;
  allowLiveRuns: boolean;
}

export interface QuotaResponse {
  ledger: {
    dateKey: string;
    counts: Record<string, number>;
    limits: Record<string, number>;
    cooldowns: Record<string, { untilIso: string | null; reason: string }>;
  };
  sandbox: {
    bwrapAvailable: boolean;
    verified: boolean;
    checks: Array<{ name: string; passed: boolean; detail: string }>;
  };
}

export function getLaunchToken(): string {
  const meta = document.querySelector('meta[name="conclave-token"]');
  return meta?.getAttribute('content') ?? '';
}

function authHeaders(): Record<string, string> {
  const tok = getLaunchToken();
  return tok ? { Authorization: `Bearer ${tok}` } : {};
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...authHeaders(),
      ...(init?.headers ?? {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string }).error ?? `HTTP ${res.status}`);
  }
  return data as T;
}

export const api = {
  health: () => fetchJson<HealthInfo>('/api/health'),
  radar: () => fetchJson<RadarSnapshot>('/api/radar'),
  radarHistory: () => fetchJson<RadarHistoryResponse>('/api/radar/history'),
  refreshRadar: () => fetchJson<{ snapshot: RadarSnapshot; warnings: string[] }>('/api/radar/refresh', { method: 'POST', body: '{}' }),
  quota: () => fetchJson<QuotaResponse>('/api/quota'),
  bench: () => fetchJson<{ suites: BenchSuiteManifest[] }>('/api/bench'),
  runs: () => fetchJson<{ runs: RunManifest[] }>('/api/runs'),
  run: (id: string) => fetchJson<RunManifest>(`/api/runs/${encodeURIComponent(id)}`),
  runEvents: (id: string) => fetchJson<{ runId: string; events: RunEvent[] }>(`/api/runs/${encodeURIComponent(id)}/events`),
  runFile: (id: string, relPath: string) =>
    fetchJson<{ path: string; content: string; bytes: number }>(
      `/api/runs/${encodeURIComponent(id)}/files/${encodeURIComponent(relPath)}`,
    ),
  routeDryRun: (body: { prompt: string; depth: string; mode: string }) =>
    fetchJson<{
      intake: { taskClass: string; deliverable: string };
      depth: string;
      mode: string;
      radarSnapshotId: string;
      radarSynthetic: boolean;
      stages: StageNode[];
    }>('/api/route', { method: 'POST', body: JSON.stringify(body) }),
  startRun: (body: { prompt: string; depth: string; mode: string; maxCalls?: number; confirmLive?: boolean }) =>
    fetchJson<{ runId: string; status: string; streamUrl: string }>('/api/runs', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  cancelRun: (id: string) => fetchJson<{ runId: string; canceling: boolean }>(`/api/runs/${encodeURIComponent(id)}/cancel`, { method: 'POST', body: '{}' }),
  artifactUrl: (runId: string, filename: string) => {
    const tok = getLaunchToken();
    const base = `/api/runs/${encodeURIComponent(runId)}/artifacts/${encodeURIComponent(filename)}`;
    return tok ? `${base}?token=${encodeURIComponent(tok)}` : base;
  },
};

export function labClass(lab: string | undefined): string {
  const l = (lab ?? '').toLowerCase();
  if (l === 'openai') return 'lab-badge lab-openai';
  if (l === 'anthropic') return 'lab-badge lab-anthropic';
  if (l === 'google') return 'lab-badge lab-google';
  if (l === 'deepseek') return 'lab-badge lab-deepseek';
  return 'lab-badge';
}
