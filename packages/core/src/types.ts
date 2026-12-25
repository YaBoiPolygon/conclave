import { z } from 'zod';

export const CONCLAVE_VERSION = '0.1.0';

export const CAPABILITIES = [
  'agentic_coding',
  'algorithmic_coding',
  'frontend_webdev',
  'math',
  'reasoning',
  'research',
  'writing',
  'science',
  'factuality',
  'instruction_following',
  'tool_use',
  'long_context',
  'vision_spatial',
  'cad_3d',
  'latency',
  'reliability',
] as const;

export type Capability = (typeof CAPABILITIES)[number];
export const CapabilitySchema = z.enum(CAPABILITIES);

export const EFFORT_LEVELS = [
  'none',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
  'unknown',
] as const;

export type EffortLevel = (typeof EFFORT_LEVELS)[number];
export const EffortLevelSchema = z.enum(EFFORT_LEVELS);

export const ROUTE_KINDS = [
  'claude-cli',
  'codex-cli',
  'agy-cli',
  'openrouter-api',
  'openai-compat-api',
  'mock',
  'replay',
] as const;

export type RouteKind = (typeof ROUTE_KINDS)[number];
export const RouteKindSchema = z.enum(ROUTE_KINDS);

export const TASK_CLASSES = [
  'app_building',
  'algorithmic_coding',
  'debugging',
  'quantitative_reasoning',
  'exam_style',
  'research',
  'writing',
  'design',
  'general',
] as const;

export type TaskClass = (typeof TASK_CLASSES)[number];
export const TaskClassSchema = z.enum(TASK_CLASSES);

export const RUN_DEPTHS = ['quick', 'standard', 'max'] as const;
export type RunDepth = (typeof RUN_DEPTHS)[number];
export const RunDepthSchema = z.enum(RUN_DEPTHS);

export const RUN_MODES = ['live', 'replay', 'mock', 'dry-run'] as const;
export type RunMode = (typeof RUN_MODES)[number];
export const RunModeSchema = z.enum(RUN_MODES);

export const BenchmarkUnitSchema = z.enum([
  'fraction',
  'percent',
  'elo',
  'scale_10',
  'eci',
  'seconds',
  'tokens_per_sec',
]);
export type BenchmarkUnit = z.infer<typeof BenchmarkUnitSchema>;

export const ObservationSchema = z.object({
  id: z.string().min(1),
  sourceId: z.string().min(1),
  upstreamBenchmarkId: z.string().min(1),
  benchmarkName: z.string().min(1),
  benchmarkRevision: z.string().optional(),
  harness: z.string().default('default'),
  rawModelLabel: z.string().min(1),
  canonicalModelId: z.string().nullable(),
  lab: z.string().default('unknown'),
  effort: EffortLevelSchema.default('unknown'),
  capability: CapabilitySchema,
  relevanceWeight: z.number().min(0).max(1).default(1),
  rawScore: z.number().finite(),
  unit: BenchmarkUnitSchema,
  direction: z.enum(['higher_is_better', 'lower_is_better']).default('higher_is_better'),
  baseline: z.number().finite().nullable().optional(),
  ceiling: z.number().finite().nullable().optional(),
  sampleCount: z.number().int().positive().nullable().optional(),
  stderr: z.number().nonnegative().nullable().optional(),
  ciLow: z.number().finite().nullable().optional(),
  ciHigh: z.number().finite().nullable().optional(),
  observedDate: z.string().nullable(),
  retrievedAt: z.string().datetime(),
  sourceUrl: z.string().url(),
});
export type Observation = z.infer<typeof ObservationSchema>;

export const CatalogEntrySchema = z.object({
  sourceId: z.string(),
  externalId: z.string(),
  canonicalModelId: z.string().nullable(),
  displayName: z.string(),
  lab: z.string(),
  contextLength: z.number().int().positive().nullable().optional(),
  inputModalities: z.array(z.string()).default(['text']),
  outputModalities: z.array(z.string()).default(['text']),
  supportsTools: z.boolean().default(false),
  supportsStructuredOutput: z.boolean().default(false),
  supportsReasoning: z.boolean().default(false),
  createdAt: z.string().nullable().optional(),
  provisional: z.boolean().default(false),
  retrievedAt: z.string().datetime(),
});
export type CatalogEntry = z.infer<typeof CatalogEntrySchema>;

export const UnresolvedAliasSchema = z.object({
  sourceId: z.string(),
  rawLabel: z.string(),
  labHint: z.string().optional(),
  suggestedCanonicalId: z.string().nullable(),
  similarity: z.number().min(0).max(1),
  observationCount: z.number().int().positive(),
});
export type UnresolvedAlias = z.infer<typeof UnresolvedAliasSchema>;

export const SourceHealthStatusSchema = z.enum([
  'ok',
  'not_modified',
  'degraded',
  'rate_limited',
  'blocked',
  'disabled',
  'withheld',
  'error',
]);
export type SourceHealthStatus = z.infer<typeof SourceHealthStatusSchema>;

export const SourceHealthSchema = z.object({
  sourceId: z.string(),
  name: z.string(),
  kind: z.enum(['scores', 'discovery']),
  url: z.string().url(),
  license: z.string(),
  attribution: z.string(),
  status: SourceHealthStatusSchema,
  lastAttemptAt: z.string().datetime().nullable(),
  lastSuccessAt: z.string().datetime().nullable(),
  lastValidDataDate: z.string().nullable(),
  observationCount: z.number().int().nonnegative().default(0),
  catalogCount: z.number().int().nonnegative().default(0),
  etag: z.string().nullable().optional(),
  lastModified: z.string().nullable().optional(),
  backoffUntil: z.string().datetime().nullable().optional(),
  degradedReason: z.string().nullable().optional(),
  rawSnapshotSha256: z.string().nullable().optional(),
  parserVersion: z.string().default('1.0.0'),
});
export type SourceHealth = z.infer<typeof SourceHealthSchema>;

export const ScoreContributionSchema = z.object({
  observationId: z.string(),
  sourceId: z.string(),
  benchmarkName: z.string(),
  harness: z.string(),
  rawScore: z.number(),
  normalizedScore: z.number(),
  effectiveWeight: z.number(),
  ageDays: z.number().nullable(),
  observedDate: z.string().nullable(),
});
export type ScoreContribution = z.infer<typeof ScoreContributionSchema>;

export const CapabilityScoreSchema = z.object({
  capability: CapabilitySchema,
  score: z.number().min(0).max(100),
  uncertainty: z.number().nonnegative(),
  observedCoverage: z.number().min(0).max(1),
  imputedContribution: z.number().min(0).max(1),
  observationCount: z.number().int().nonnegative(),
  effectiveWeightSum: z.number().nonnegative(),
  latestObservedDate: z.string().nullable(),
  contributions: z.array(ScoreContributionSchema),
});
export type CapabilityScore = z.infer<typeof CapabilityScoreSchema>;

export const ModelRadarProfileSchema = z.object({
  key: z.string(), // canonicalModelId@effort
  canonicalModelId: z.string(),
  displayName: z.string(),
  lab: z.string(),
  release: z.string(),
  effort: EffortLevelSchema,
  provisional: z.boolean().default(false),
  overallScore: z.number().min(0).max(100),
  overallUncertainty: z.number().nonnegative(),
  sourcesPresent: z.array(z.string()),
  observationCount: z.number().int().nonnegative(),
  latestObservedDate: z.string().nullable(),
  capabilities: z.record(CapabilitySchema, CapabilityScoreSchema).or(z.record(z.string(), CapabilityScoreSchema)),
});
export type ModelRadarProfile = z.infer<typeof ModelRadarProfileSchema>;

export const RadarSnapshotSchema = z.object({
  schemaVersion: z.literal('1.0.0'),
  snapshotId: z.string(),
  createdAt: z.string().datetime(),
  synthetic: z.boolean().default(false),
  sources: z.array(SourceHealthSchema),
  models: z.array(ModelRadarProfileSchema),
  catalog: z.array(CatalogEntrySchema),
  unresolvedAliases: z.array(UnresolvedAliasSchema),
  deduplicatedCount: z.number().int().nonnegative(),
  totalObservations: z.number().int().nonnegative(),
  capabilityLeaders: z.record(
    z.string(),
    z.array(
      z.object({
        key: z.string(),
        canonicalModelId: z.string(),
        displayName: z.string(),
        lab: z.string(),
        effort: EffortLevelSchema,
        score: z.number(),
        uncertainty: z.number(),
        observedCoverage: z.number(),
        observationCount: z.number().int(),
        latestObservedDate: z.string().nullable(),
      }),
    ),
  ),
});
export type RadarSnapshot = z.infer<typeof RadarSnapshotSchema>;

export const RadarHistoryPointSchema = z.object({
  snapshotId: z.string(),
  timestamp: z.string().datetime(),
  synthetic: z.boolean().default(false),
  sourcesOk: z.number().int().nonnegative(),
  totalObservations: z.number().int().nonnegative(),
  leaders: z.record(
    z.string(),
    z.object({
      key: z.string(),
      displayName: z.string(),
      lab: z.string(),
      score: z.number(),
      uncertainty: z.number(),
    }),
  ),
});
export type RadarHistoryPoint = z.infer<typeof RadarHistoryPointSchema>;

// --- Adapter & Quota Types ---

export const QuotaBucketSchema = z.object({
  id: z.string(),
  window: z.string(),
  remainingFraction: z.number().min(0).max(1).nullable(),
  resetAt: z.string().nullable(),
  description: z.string().optional(),
});
export type QuotaBucket = z.infer<typeof QuotaBucketSchema>;

export const QuotaPoolStatusSchema = z.object({
  poolId: z.string(),
  adapterId: RouteKindSchema,
  label: z.string(),
  available: z.boolean(),
  minRemainingFraction: z.number().min(0).max(1).nullable(),
  buckets: z.array(QuotaBucketSchema),
  cooldownUntil: z.string().datetime().nullable().optional(),
  cooldownReason: z.string().nullable().optional(),
  checkedAt: z.string().datetime(),
});
export type QuotaPoolStatus = z.infer<typeof QuotaPoolStatusSchema>;

export const ReachableModelSchema = z.object({
  route: RouteKindSchema,
  routeModelId: z.string(),
  canonicalModelId: z.string(),
  displayName: z.string(),
  lab: z.string(),
  effort: EffortLevelSchema,
  poolId: z.string(),
  supportsTools: z.boolean().default(false),
  supportsVision: z.boolean().default(false),
  supportsStructuredOutput: z.boolean().default(true),
  localSubscription: z.boolean().default(true),
  verified: z.boolean().default(false),
  available: z.boolean().default(true),
  unavailableReason: z.string().nullable().optional(),
});
export type ReachableModel = z.infer<typeof ReachableModelSchema>;

export const AdapterCallUsageSchema = z.object({
  inputTokens: z.number().int().nonnegative().default(0),
  outputTokens: z.number().int().nonnegative().default(0),
  cachedInputTokens: z.number().int().nonnegative().default(0),
  reasoningTokens: z.number().int().nonnegative().default(0),
  totalTokens: z.number().int().nonnegative().default(0),
  estimatedCostUsd: z.number().nonnegative().nullable().optional(),
});
export type AdapterCallUsage = z.infer<typeof AdapterCallUsageSchema>;

export const AdapterStreamEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('start'), timestamp: z.string(), route: RouteKindSchema, requestedModel: z.string() }),
  z.object({ type: z.literal('delta'), timestamp: z.string(), text: z.string() }),
  z.object({ type: z.literal('tool'), timestamp: z.string(), summary: z.string() }),
  z.object({ type: z.literal('warning'), timestamp: z.string(), message: z.string() }),
  z.object({ type: z.literal('complete'), timestamp: z.string(), ok: z.boolean() }),
]);
export type AdapterStreamEvent = z.infer<typeof AdapterStreamEventSchema>;

export const AdapterErrorKindSchema = z.enum([
  'rate_limit',
  'quota_exhausted',
  'timeout',
  'auth',
  'invalid_output',
  'process_crash',
  'canceled',
  'unavailable',
  'policy_blocked',
]);
export type AdapterErrorKind = z.infer<typeof AdapterErrorKindSchema>;

export const AdapterResultSchema = z.object({
  ok: z.boolean(),
  route: RouteKindSchema,
  requestedModelId: z.string(),
  resolvedModelId: z.string(),
  effort: EffortLevelSchema,
  text: z.string(),
  structured: z.unknown().optional(),
  usage: AdapterCallUsageSchema,
  durationMs: z.number().nonnegative(),
  exitCode: z.number().int().nullable(),
  errorKind: AdapterErrorKindSchema.nullable().optional(),
  errorMessage: z.string().nullable().optional(),
  retryAfterIso: z.string().nullable().optional(),
  fromReplay: z.boolean().default(false),
  fingerprint: z.string().optional(),
});
export type AdapterResult = z.infer<typeof AdapterResultSchema>;

// --- Orchestrator / DAG / Run Types ---

export const StageRoleSchema = z.enum([
  'architect',
  'implementer',
  'specialist',
  'critic',
  'synthesizer',
  'verifier',
  'repairer',
]);
export type StageRole = z.infer<typeof StageRoleSchema>;

export const StageStatusSchema = z.enum([
  'pending',
  'routed',
  'running',
  'completed',
  'failed',
  'skipped',
  'canceled',
]);
export type StageStatus = z.infer<typeof StageStatusSchema>;

export const CandidateDecisionSchema = z.object({
  route: RouteKindSchema,
  routeModelId: z.string(),
  canonicalModelId: z.string(),
  displayName: z.string(),
  lab: z.string(),
  effort: EffortLevelSchema,
  poolId: z.string(),
  weightedScore: z.number(),
  uncertainty: z.number(),
  riskAdjustedUtility: z.number(),
  observedCoverage: z.number(),
  eligible: z.boolean(),
  rejectionReason: z.string().nullable().optional(),
  tieBreakNotes: z.array(z.string()).default([]),
});
export type CandidateDecision = z.infer<typeof CandidateDecisionSchema>;

export const StageRouteDecisionSchema = z.object({
  stageId: z.string(),
  radarSnapshotId: z.string(),
  selected: CandidateDecisionSchema.nullable(),
  runnersUp: z.array(CandidateDecisionSchema),
  rejected: z.array(CandidateDecisionSchema),
  diversityNote: z.string().nullable().optional(),
  substitutionNote: z.string().nullable().optional(),
  provisional: z.boolean().default(false),
});
export type StageRouteDecision = z.infer<typeof StageRouteDecisionSchema>;

export const CritiqueFindingSchema = z.object({
  id: z.string(),
  severity: z.enum(['high', 'medium', 'low']),
  category: z.string(),
  location: z.string(),
  evidence: z.string(),
  checkableCorrection: z.string(),
  disposition: z.enum(['open', 'fixed', 'accepted_risk', 'invalid']).default('open'),
  dispositionNote: z.string().optional(),
});
export type CritiqueFinding = z.infer<typeof CritiqueFindingSchema>;

export const StageNodeSchema = z.object({
  id: z.string().min(1),
  title: z.string(),
  role: StageRoleSchema,
  dependsOn: z.array(z.string()).default([]),
  capabilityWeights: z.record(CapabilitySchema, z.number().min(0).max(1)).or(z.record(z.string(), z.number().min(0).max(1))),
  requireDifferentLabFrom: z.array(z.string()).default([]),
  requiredModalities: z.array(z.string()).default(['text']),
  acceptanceChecks: z.array(z.string()).default([]),
  promptTemplateVersion: z.string().default('v1'),
  status: StageStatusSchema.default('pending'),
  routeDecision: StageRouteDecisionSchema.nullable().optional(),
  resolvedModelId: z.string().nullable().optional(),
  startedAt: z.string().datetime().nullable().optional(),
  finishedAt: z.string().datetime().nullable().optional(),
  durationMs: z.number().nonnegative().nullable().optional(),
  usage: AdapterCallUsageSchema.nullable().optional(),
  outputSummary: z.string().nullable().optional(),
  critiqueFindings: z.array(CritiqueFindingSchema).optional(),
  errorMessage: z.string().nullable().optional(),
});
export type StageNode = z.infer<typeof StageNodeSchema>;

export const VerificationCheckSchema = z.object({
  id: z.string(),
  name: z.string(),
  kind: z.enum(['sandbox', 'typecheck', 'unit_test', 'playwright', 'axe', 'recomputation', 'citation', 'rubric']),
  passed: z.boolean(),
  blocked: z.boolean().default(false),
  summary: z.string(),
  durationMs: z.number().nonnegative(),
  artifacts: z.array(z.string()).default([]),
});
export type VerificationCheck = z.infer<typeof VerificationCheckSchema>;

export const RunStatusSchema = z.enum([
  'pending',
  'running',
  'verified',
  'completed_unverified',
  'partial',
  'blocked',
  'unavailable',
  'canceled',
  'failed',
]);
export type RunStatus = z.infer<typeof RunStatusSchema>;

export const RunManifestSchema = z.object({
  schemaVersion: z.literal('1.0.0'),
  runId: z.string(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  prompt: z.string(),
  taskClass: TaskClassSchema,
  deliverable: z.string(),
  depth: RunDepthSchema,
  mode: RunModeSchema,
  status: RunStatusSchema,
  radarSnapshotId: z.string(),
  radarSynthetic: z.boolean().default(false),
  maxCalls: z.number().int().positive(),
  callsUsed: z.number().int().nonnegative(),
  repairRoundsUsed: z.number().int().nonnegative(),
  stages: z.array(StageNodeSchema),
  verificationChecks: z.array(VerificationCheckSchema).default([]),
  workspaceDir: z.string().nullable().optional(),
  materializedFiles: z.array(z.string()).default([]),
  artifacts: z.array(z.string()).default([]),
  finalOutput: z.string().nullable().optional(),
  errorSummary: z.string().nullable().optional(),
});
export type RunManifest = z.infer<typeof RunManifestSchema>;

export const RunEventSchema = z.object({
  seq: z.number().int().nonnegative(),
  runId: z.string(),
  timestamp: z.string().datetime(),
  type: z.enum([
    'run.started',
    'intake.completed',
    'plan.validated',
    'stage.routed',
    'stage.started',
    'stage.delta',
    'stage.completed',
    'stage.failed',
    'stage.rerouted',
    'critique.recorded',
    'workspace.materialized',
    'verify.check',
    'repair.started',
    'run.finished',
    'run.canceled',
  ]),
  stageId: z.string().optional(),
  payload: z.record(z.string(), z.unknown()).default({}),
});
export type RunEvent = z.infer<typeof RunEventSchema>;
