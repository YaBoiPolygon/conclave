import { z } from 'zod';

export const CONCLAVE_VERSION = '2.0.0';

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
