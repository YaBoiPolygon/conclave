import { z } from 'zod';
import { deriveStructuralIdentity, inferLabFromLabel, resolveModelIdentity, describeCanonicalModel } from '../radar/identity.js';
import type { EffortLevel } from '../types.js';
import { poolKeyFor } from './pools.js';

/**
 * The T3 Code `orchestrator_capabilities` response, read defensively: unknown
 * fields pass through, and one malformed provider or model never hides the rest.
 */
const RawOptionSchema = z
  .object({
    id: z.string().min(1).max(80),
    values: z.array(z.union([z.string(), z.boolean()])).default([]),
    default: z.union([z.string(), z.boolean()]).optional(),
  })
  .passthrough();

const RawModelSchema = z
  .object({ id: z.string().min(1).max(200), label: z.string().max(200).optional(), options: z.array(z.unknown()).optional() })
  .passthrough();

const RawProviderSchema = z
  .object({
    providerInstanceId: z.string().min(1).max(200),
    driverKind: z.string().min(1).max(80),
    displayName: z.string().max(200).optional(),
    models: z.array(z.unknown()).default([]),
    omittedModels: z.number().optional(),
    canRunChildTask: z.boolean().default(false),
    canRunCrossProviderChildTask: z.boolean().optional(),
    constraints: z.array(z.string()).default([]),
    runtimeModes: z.array(z.string()).optional(),
  })
  .passthrough();

const RawCapabilitiesSchema = z
  .object({
    parentThreadId: z.string().optional(),
    inheritedProviderInstanceId: z.string().optional(),
    runtimeMode: z.string().optional(),
    providers: z.array(z.unknown()),
    features: z.record(z.string(), z.unknown()).default({}),
  })
  .passthrough();

export const OptionValueSchema = z.union([z.string(), z.boolean()]);
export type OptionValue = z.infer<typeof OptionValueSchema>;

export const CatalogModelSchema = z.object({
  id: z.string(),
  label: z.string(),
  lab: z.string(),
  family: z.string(),
  canonicalId: z.string().nullable(),
  /** No benchmark identity: routable, but on the prior alone. */
  provisional: z.boolean(),
  poolKey: z.string(),
  /** The option that sets reasoning effort, found by its values and never by its name. */
  effort: z.object({ optionId: z.string(), values: z.array(z.string()), default: z.string().nullable() }).nullable(),
  /** Every other option pinned to its default, so nothing expensive is inherited. */
  pinnedOptions: z.record(z.string(), OptionValueSchema),
});
export type CatalogModel = z.infer<typeof CatalogModelSchema>;

export const AccountSchema = z.object({
  id: z.string(),
  driver: z.string(),
  nickname: z.string(),
  usable: z.boolean(),
  unusableReason: z.string().nullable(),
  models: z.array(CatalogModelSchema),
  omittedModels: z.number(),
});
export type Account = z.infer<typeof AccountSchema>;

export const CatalogSchema = z.object({
  schemaVersion: z.literal(2),
  syncedAt: z.string(),
  runtimeMode: z.string().nullable(),
  features: z.record(z.string(), z.unknown()),
  accounts: z.array(AccountSchema),
  warnings: z.array(z.string()),
});
export type Catalog = z.infer<typeof CatalogSchema>;

const EFFORT_WORDS: Record<string, EffortLevel> = {
  none: 'none',
  off: 'none',
  minimal: 'none',
  low: 'low',
  medium: 'medium',
  high: 'high',
  xhigh: 'xhigh',
  max: 'max',
};
const EFFORT_ORDER: EffortLevel[] = ['none', 'low', 'medium', 'high', 'xhigh', 'max'];

export function effortRank(value: string): number {
  const level = EFFORT_WORDS[value.toLowerCase()];
  return level ? EFFORT_ORDER.indexOf(level) : -1;
}

export function effortLevelOf(value: string | null): EffortLevel {
  return (value && EFFORT_WORDS[value.toLowerCase()]) || 'unknown';
}

/**
 * The offered value closest to `target` without exceeding it. Values outside the
 * known scale ("ultra", "auto", "persistent") are never picked automatically.
 */
export function pickEffort(model: CatalogModel, target: EffortLevel): string | null {
  if (!model.effort) return null;
  const known = model.effort.values.filter((v) => effortRank(v) >= 0).sort((a, b) => effortRank(a) - effortRank(b));
  const goal = EFFORT_ORDER.indexOf(target);
  return known.filter((v) => effortRank(v) <= goal).at(-1) ?? known[0] ?? null;
}

function normalizeModel(raw: z.infer<typeof RawModelSchema>, driver: string): CatalogModel {
  let resolved = resolveModelIdentity(raw.id);
  if (!resolved.canonicalId && raw.label) {
    const byLabel = resolveModelIdentity(raw.label);
    if (byLabel.canonicalId) resolved = byLabel;
  }
  const meta = resolved.canonicalId ? describeCanonicalModel(resolved.canonicalId) : null;
  const inferred = inferLabFromLabel(`${raw.id} ${raw.label ?? ''}`);
  const lab = meta?.lab ?? inferred;
  let effort: CatalogModel['effort'] = null;
  const pinned: Record<string, OptionValue> = {};
  for (const item of raw.options ?? []) {
    const opt = RawOptionSchema.safeParse(item);
    if (!opt.success) continue;
    const { id, values, default: def } = opt.data;
    const words = values.filter((v): v is string => typeof v === 'string');
    if (!effort && words.filter((v) => effortRank(v) >= 0).length >= 2) {
      effort = { optionId: id, values: words, default: typeof def === 'string' ? def : null };
    } else if (def !== undefined) {
      pinned[id] = def;
    } else if (values.includes(false)) {
      pinned[id] = false;
    }
  }
  return {
    id: raw.id,
    label: raw.label ?? meta?.displayName ?? raw.id,
    lab,
    family: meta?.family ?? deriveStructuralIdentity(raw.id)?.family ?? raw.id,
    canonicalId: resolved.canonicalId,
    provisional: resolved.canonicalId === null,
    poolKey: poolKeyFor(driver, lab),
    effort,
    pinnedOptions: pinned,
  };
}

export interface SyncResult {
  catalog: Catalog;
  threadId: string | null;
}

/** Turn a raw capabilities response into the per-user catalog. Throws if it is not one. */
export function normalizeCapabilities(input: unknown, now = new Date()): SyncResult {
  let value = input;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      throw new Error('That is not valid JSON. Pass the orchestrator_capabilities result unchanged.');
    }
  }
  const parsed = RawCapabilitiesSchema.safeParse(value);
  if (!parsed.success) {
    throw new Error('That does not look like an orchestrator_capabilities result: it has no "providers" list.');
  }
  const warnings: string[] = [];
  const accounts: Account[] = [];
  const seenIds = new Set<string>();
  // Compared without case, and never equal to a label the picker uses itself.
  const taken = new Set(['none of these']);
  for (const item of parsed.data.providers) {
    const provider = RawProviderSchema.safeParse(item);
    if (!provider.success) {
      warnings.push('Skipped one provider entry that could not be read.');
      continue;
    }
    const p = provider.data;
    if (seenIds.has(p.providerInstanceId)) continue;
    seenIds.add(p.providerInstanceId);
    const models: CatalogModel[] = [];
    for (const rawModel of p.models) {
      const model = RawModelSchema.safeParse(rawModel);
      if (model.success && !models.some((m) => m.id === model.data.id)) models.push(normalizeModel(model.data, p.driverKind));
    }
    const reachable = p.canRunCrossProviderChildTask !== false || p.providerInstanceId === parsed.data.inheritedProviderInstanceId;
    const usable = p.canRunChildTask && reachable && models.length > 0;
    // Two accounts may share a nickname; the picker needs them told apart.
    const base = p.displayName?.trim() || p.driverKind;
    let nickname = base;
    for (let n = 2; taken.has(nickname.toLowerCase()); n++) nickname = `${base} (${n})`;
    taken.add(nickname.toLowerCase());
    accounts.push({
      id: p.providerInstanceId,
      driver: p.driverKind,
      nickname,
      usable,
      unusableReason: usable ? null : (p.constraints[0] ?? (models.length === 0 ? 'T3 lists no models for it.' : 'T3 cannot run child tasks on it.')),
      models,
      omittedModels: p.omittedModels ?? 0,
    });
  }
  return {
    threadId: parsed.data.parentThreadId ?? null,
    catalog: {
      schemaVersion: 2,
      syncedAt: now.toISOString(),
      runtimeMode: parsed.data.runtimeMode ?? null,
      features: parsed.data.features,
      accounts,
      warnings,
    },
  };
}

export function labsOf(account: Account): string[] {
  return [...new Set(account.models.map((m) => m.lab))].filter((l) => l !== 'Unknown').sort();
}

export interface CoverageRow {
  lab: string;
  via: Array<{ accountId: string; nickname: string; poolId: string; models: string[] }>;
}

/** Which labs the approved accounts reach, and through which pools. */
export function coverageOf(accounts: Account[]): CoverageRow[] {
  const rows = new Map<string, CoverageRow>();
  for (const account of accounts) {
    for (const model of account.models) {
      const row = rows.get(model.lab) ?? { lab: model.lab, via: [] };
      rows.set(model.lab, row);
      const poolId = poolIdOf(account.id, model.poolKey);
      const entry = row.via.find((v) => v.poolId === poolId);
      if (entry) entry.models.push(model.label);
      else row.via.push({ accountId: account.id, nickname: account.nickname, poolId, models: [model.label] });
    }
  }
  return [...rows.values()].sort((a, b) => b.via.length - a.via.length || a.lab.localeCompare(b.lab));
}

export function poolIdOf(accountId: string, poolKey: string): string {
  return `${accountId}::${poolKey}`;
}
