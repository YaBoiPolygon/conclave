import path from 'node:path';
import { z } from 'zod';
import { spawnBoundedSubprocess } from '../sandbox.js';
import { getConclavePaths, readJsonIfExists, withFileLock, writeJsonAtomic } from '../storage.js';
import { effortLevelOf, poolIdOf, type Account, type CatalogModel } from './host.js';
import { hasSeparatePools, profileFor } from './pools.js';

/**
 * Two sources, never mixed up:
 * - measured: `t3 usage limits`, a documented read-only command (T3 Code 0.1.18+).
 * - estimated: units counted here, against a capacity learned from real limit hits.
 */
export type UsageSource = 'measured' | 'estimated';

const WindowSchema = z
  .object({
    id: z.string(),
    kind: z.string(),
    label: z.string(),
    usedPercent: z.number().min(0).max(100),
    resetsAt: z.string().optional(),
    modelIds: z.array(z.string()).optional(),
  })
  .passthrough();
export type MeasuredWindow = Pick<z.infer<typeof WindowSchema>, 'id' | 'kind' | 'label' | 'usedPercent' | 'resetsAt' | 'modelIds'>;

const LimitsReportSchema = z
  .object({
    accounts: z.array(
      z
        .object({
          id: z.string(),
          driver: z.string(),
          displayName: z.string().nullable().optional(),
          limits: z.object({ checkedAt: z.string(), windows: z.array(z.unknown()) }).passthrough(),
        })
        .passthrough(),
    ),
  })
  .passthrough();

export interface MeasuredAccount {
  checkedAt: string;
  windows: MeasuredWindow[];
}

const UsageStateSchema = z.object({
  schemaVersion: z.literal(2),
  events: z.array(z.object({ at: z.string(), poolId: z.string(), units: z.number(), runId: z.string(), key: z.string().optional() })).default([]),
  /** Learned units per window: poolId -> minutes -> capacity. */
  capacity: z.record(z.string(), z.record(z.string(), z.object({ units: z.number(), hits: z.number() }))).default({}),
  cooldowns: z
    .record(z.string(), z.object({ until: z.string(), known: z.boolean(), reason: z.string(), recordedAt: z.string(), strikes: z.number() }))
    .default({}),
});
export type UsageState = z.infer<typeof UsageStateSchema>;

export function emptyUsage(): UsageState {
  return { schemaVersion: 2, events: [], capacity: {}, cooldowns: {} };
}

export function loadUsage(homeDir?: string): UsageState {
  try {
    const parsed = UsageStateSchema.safeParse(readJsonIfExists<unknown>(getConclavePaths(homeDir).usagePath));
    return parsed.success ? parsed.data : emptyUsage();
  } catch {
    return emptyUsage();
  }
}

export async function updateUsage(homeDir: string | undefined, change: (state: UsageState) => void): Promise<UsageState> {
  const paths = getConclavePaths(homeDir);
  return withFileLock(path.join(paths.home, '.usage.lock'), async () => {
    const state = loadUsage(homeDir);
    change(state);
    writeJsonAtomic(paths.usagePath, state);
    return state;
  });
}

// --- Estimation -----------------------------------------------------------

const EFFORT_UNITS: Record<string, number> = { none: 0.4, low: 0.5, medium: 1, high: 1.7, xhigh: 2.6, max: 4, unknown: 1.2 };
const ROLE_UNITS: Record<string, number> = { architect: 0.6, maker: 1.5, critic: 0.8, judge: 0.7, synthesizer: 1.4, repairer: 1, reviewer: 1.2 };

/** Names that vendors give small, cheap tiers. A wrong guess only skews an estimate. */
const SMALL_MODEL = /(?:^|[-_ .])(mini|nano|lite|flash|haiku|luna|small|air|instant)(?:$|[-_ .])/i;

/**
 * One unit is roughly one medium-effort child task on a full-size model. It is a
 * relative weight for planning, not a provider's own number.
 */
export function estimateUnits(model: CatalogModel, effort: string | null, role: string): number {
  const size = SMALL_MODEL.test(`${model.id} ${model.label}`) ? 0.3 : 1;
  return Number((size * (EFFORT_UNITS[effortLevelOf(effort)] ?? 1.2) * (ROLE_UNITS[role] ?? 1)).toFixed(3));
}

/** After a task ends, let its real duration correct the guess, within 0.4x to 2.5x. */
export function settleUnits(planned: number, durationMs: number | null): number {
  if (!durationMs || durationMs <= 0) return planned;
  const typicalMs = 150_000 * planned;
  const ratio = Math.min(2.5, Math.max(0.4, Math.sqrt(durationMs / typicalMs)));
  return Number((planned * ratio).toFixed(3));
}

/** Starting guesses until a pool has hit a real limit. Deliberately round. */
const PRIOR_CAPACITY: Record<'short' | 'long', number> = { short: 40, long: 250 };

export interface PoolUsage {
  poolId: string;
  /** Used share of the tightest window, 0 to 1. */
  used: number;
  /** `measured` only while `used` is exactly what the provider said. */
  source: UsageSource;
  /** The provider's own number, kept apart from anything added here. */
  reading: { used: number; at: string } | null;
  /** For measured: when T3 last asked the provider. */
  asOf: string | null;
  window: string;
  resetsAt: string | null;
  /** Share of the tightest window that one unit is expected to take. */
  perUnit: number;
  /** An estimate gains weight once a real limit was seen. */
  confidence: 'measured' | 'learned' | 'guess';
  cooldownUntil: string | null;
  cooldownKnown: boolean;
}

function capacityOf(state: UsageState, poolId: string, window: { id: 'short' | 'long'; minutes: number }, planSize: number) {
  const learned = state.capacity[poolId]?.[String(window.minutes)];
  return learned && learned.hits > 0
    ? { units: learned.units, learned: true }
    : { units: Math.max(PRIOR_CAPACITY[window.id] * planSize, learned?.units ?? 0), learned: false };
}

/** A limit that has passed emptied its window, so work from before it no longer counts there. */
function lastReset(state: UsageState, poolId: string, driver: string, minutes: number, now: Date): number {
  const c = state.cooldowns[poolId];
  if (!c || Date.parse(c.until) > now.getTime()) return 0;
  const windows = profileFor(driver).windows;
  const horizon = Date.parse(c.until) - Date.parse(c.recordedAt);
  const hit = c.known ? (windows.find((w) => horizon <= w.minutes * 60_000) ?? windows.at(-1)!) : windows[0]!;
  return minutes <= hit.minutes ? Date.parse(c.until) : 0;
}

export function unitsWithin(state: UsageState, poolId: string, minutes: number, now: Date, after = 0): number {
  const since = Math.max(after, now.getTime() - minutes * 60_000);
  return state.events.filter((e) => e.poolId === poolId && Date.parse(e.at) >= since).reduce((sum, e) => sum + e.units, 0);
}

const GENERIC_WINDOW = /^(session|weekly|monthly|plan|usage|quota|5-?hour|daily|other)\b/i;

/** Whether a measured window limits this model. Provider-specific caps name the models they cover. */
export function windowApplies(window: MeasuredWindow, driver: string, model: Pick<CatalogModel, 'id' | 'label' | 'poolKey'>): boolean {
  if (window.modelIds?.length) return window.modelIds.includes(model.id);
  if (hasSeparatePools(driver)) {
    const pools = profileFor(driver).pools;
    const own = pools.find((p) => p.measured && (p.measured.test(window.id) || p.measured.test(window.label)));
    if (own) return own.key === model.poolKey;
  }
  if (GENERIC_WINDOW.test(window.label)) return true;
  // A window named after a model, such as a weekly cap on one family.
  const words = window.label.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !/^(claude|gpt|gemini|weekly|limit|model|models|only)$/.test(w));
  if (words.length === 0) return true;
  const name = `${model.id} ${model.label}`.toLowerCase();
  return words.some((w) => name.includes(w));
}

export function poolUsage(input: {
  state: UsageState;
  measured: Map<string, MeasuredAccount> | null;
  account: Account;
  model: CatalogModel;
  planSize?: number;
  now: Date;
}): PoolUsage {
  const { state, account, model, now } = input;
  const poolId = poolIdOf(account.id, model.poolKey);
  const cooldown = activeCooldown(state, poolId, now);
  const cool = { cooldownUntil: cooldown?.until ?? null, cooldownKnown: cooldown?.known ?? false };
  const live = input.measured?.get(account.id);
  const windows = live?.windows.filter((w) => windowApplies(w, account.driver, model)) ?? [];

  let guess: PoolUsage | null = null;
  for (const window of profileFor(account.driver).windows) {
    const capacity = capacityOf(state, poolId, window, input.planSize ?? 1);
    const used = unitsWithin(state, poolId, window.minutes, now, lastReset(state, poolId, account.driver, window.minutes, now)) / capacity.units;
    if (!guess || used > guess.used) {
      guess = {
        poolId,
        used: Math.min(1, used),
        source: 'estimated',
        reading: null,
        asOf: null,
        window: window.label,
        resetsAt: null,
        perUnit: 1 / capacity.units,
        confidence: capacity.learned ? 'learned' : 'guess',
        ...cool,
      };
    }
  }
  if (!live || windows.length === 0) return guess!;

  // A window whose reset has passed is empty now, whatever the old reading says. The others still bind.
  const current = windows.map((w) => ({ w, reset: Boolean(w.resetsAt && Date.parse(w.resetsAt) <= now.getTime()) }));
  const tight = current.sort((a, b) => (b.reset ? 0 : b.w.usedPercent) - (a.reset ? 0 : a.w.usedPercent))[0]!;
  // What this machine spent since T3 last asked the provider is a guess on top of the reading.
  const since = Date.parse(live.checkedAt);
  const extra = state.events.filter((e) => e.poolId === poolId && Date.parse(e.at) > since).reduce((sum, e) => sum + e.units, 0);
  const exact = extra === 0 && !tight.reset;
  const base = tight.reset ? 0 : tight.w.usedPercent / 100;
  return {
    poolId,
    used: Math.min(1, base + extra * guess!.perUnit),
    source: exact ? 'measured' : 'estimated',
    reading: tight.reset ? null : { used: base, at: live.checkedAt },
    asOf: live.checkedAt,
    window: tight.w.label,
    resetsAt: tight.reset ? null : (tight.w.resetsAt ?? null),
    perUnit: guess!.perUnit,
    confidence: exact ? 'measured' : guess!.confidence,
    ...cool,
  };
}

export function activeCooldown(state: UsageState, poolId: string, now: Date) {
  const cooldown = state.cooldowns[poolId];
  return cooldown && Date.parse(cooldown.until) > now.getTime() ? cooldown : null;
}

const BACKOFF_MINUTES = [30, 60, 120, 300];

/** Bench a pool until its reset, or on a growing schedule when no reset was given. */
export function recordLimitHit(state: UsageState, input: { poolId: string; driver: string; resetAt: string | null; reason: string; now: Date }): string {
  const { poolId, now } = input;
  const previous = state.cooldowns[poolId];
  const recent = previous && now.getTime() - Date.parse(previous.recordedAt) < 12 * 3_600_000;
  const strikes = recent ? previous.strikes + 1 : 1;
  const until =
    input.resetAt ?? new Date(now.getTime() + BACKOFF_MINUTES[Math.min(strikes, BACKOFF_MINUTES.length) - 1]! * 60_000).toISOString();
  state.cooldowns[poolId] = { until, known: input.resetAt !== null, reason: input.reason.slice(0, 200), recordedAt: now.toISOString(), strikes };

  // Learn: units spent in the window that just ran out are a capacity sample.
  const windows = profileFor(input.driver).windows;
  const horizon = Date.parse(until) - now.getTime();
  const hit = input.resetAt ? (windows.find((w) => horizon <= w.minutes * 60_000) ?? windows.at(-1)!) : windows[0]!;
  const seen = unitsWithin(state, poolId, hit.minutes, now);
  if (seen > 0) {
    const byWindow = (state.capacity[poolId] ??= {});
    const old = byWindow[String(hit.minutes)];
    // Geometric average, so one odd sample moves the estimate by at most its square root.
    const units = old && old.hits > 0 ? Math.sqrt(old.units * seen) : seen;
    byWindow[String(hit.minutes)] = { units: Number(Math.max(1, units).toFixed(2)), hits: (old?.hits ?? 0) + 1 };
  }
  return until;
}

export function recordSpend(state: UsageState, input: { poolId: string; units: number; runId: string; driver: string; now: Date; key?: string }): void {
  // A replay after a crash must not count the same task twice.
  if (input.key && state.events.some((e) => e.key === input.key)) return;
  state.events.push({ at: input.now.toISOString(), poolId: input.poolId, units: input.units, runId: input.runId, ...(input.key ? { key: input.key } : {}) });
  const cutoff = input.now.getTime() - 32 * 86_400_000;
  state.events = state.events.filter((e) => Date.parse(e.at) > cutoff).slice(-5000);
  // Spending past the believed capacity without a limit proves it was too low.
  for (const window of profileFor(input.driver).windows) {
    const cell = state.capacity[input.poolId]?.[String(window.minutes)];
    const used = unitsWithin(state, input.poolId, window.minutes, input.now);
    if (cell && used > cell.units) cell.units = Number((used * 1.15).toFixed(2));
  }
}

// --- Measured usage -------------------------------------------------------

export const T3_USAGE_MIN_VERSION = [0, 1, 18] as const;

export function parseT3Version(text: string): [number, number, number] | null {
  const m = text.match(/(\d+)\.(\d+)\.(\d+)/);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

function atLeast(v: readonly number[], min: readonly number[]): boolean {
  for (let i = 0; i < 3; i++) if (v[i]! !== min[i]!) return v[i]! > min[i]!;
  return true;
}

export interface UsageProbe {
  available: boolean;
  t3Version: string | null;
  reason: string;
  accounts: Map<string, MeasuredAccount>;
}

export type RunCommand = (command: string, args: string[]) => Promise<{ exitCode: number | null; stdout: string }>;

const runT3: RunCommand = (command, args) =>
  spawnBoundedSubprocess(command, args, { cwd: process.cwd(), env: process.env, timeoutMs: 12_000, maxStdoutBytes: 1024 * 1024 });

/** Match T3's report to accounts. An ambiguous row is dropped rather than guessed. */
export function matchMeasuredAccounts(report: unknown, accounts: Account[]): Map<string, MeasuredAccount> {
  const out = new Map<string, MeasuredAccount>();
  const parsed = LimitsReportSchema.safeParse(report);
  if (!parsed.success) return out;
  for (const row of parsed.data.accounts) {
    const byId = accounts.find((a) => row.id.endsWith(`:${a.id}`));
    const named = accounts.filter((a) => a.driver === row.driver && a.nickname === row.displayName?.trim());
    const sameDriver = accounts.filter((a) => a.driver === row.driver);
    const rowsOfDriver = parsed.data.accounts.filter((r) => r.driver === row.driver);
    const account =
      byId ?? (named.length === 1 ? named[0] : undefined) ?? (sameDriver.length === 1 && rowsOfDriver.length === 1 ? sameDriver[0] : undefined);
    if (!account) continue;
    const windows: MeasuredWindow[] = [];
    for (const raw of row.limits.windows) {
      const w = WindowSchema.safeParse(raw);
      if (w.success) {
        const { id, kind, label, usedPercent, resetsAt, modelIds } = w.data;
        windows.push({ id, kind, label, usedPercent, resetsAt, modelIds });
      }
    }
    if (windows.length > 0) out.set(account.id, { checkedAt: row.limits.checkedAt, windows });
  }
  return out;
}

/**
 * Ask T3 for its cached limits. The version is checked first because T3 before
 * 0.1.18 reads `usage` as a folder to open and would start a server.
 * Emails and plan names in the report are never stored.
 */
export async function readMeasuredUsage(accounts: Account[], run: RunCommand = runT3): Promise<UsageProbe> {
  const none = (reason: string, t3Version: string | null = null): UsageProbe => ({ available: false, t3Version, reason, accounts: new Map() });
  if (process.env.CONCLAVE_OFFLINE_ONLY === '1' && run === runT3) return none('Offline mode.');
  let versionText: string;
  try {
    const res = await run('t3', ['--version']);
    if (res.exitCode !== 0) return none('The t3 command did not report a version.');
    versionText = res.stdout;
  } catch {
    return none('The t3 command is not on this PATH.');
  }
  const version = parseT3Version(versionText);
  if (!version) return none('The t3 command did not report a version.');
  const label = version.join('.');
  if (!atLeast(version, T3_USAGE_MIN_VERSION)) return none(`T3 Code ${label} cannot report usage. ${T3_USAGE_MIN_VERSION.join('.')} or newer can.`, label);
  try {
    const res = await run('t3', ['usage', 'limits']);
    if (res.exitCode !== 0) return none('T3 Code could not read its limits. Is the server running?', label);
    const matched = matchMeasuredAccounts(JSON.parse(res.stdout), accounts);
    if (matched.size === 0) return none('T3 Code reported no limits for these accounts. Open Usage in T3 once to allow access.', label);
    return { available: true, t3Version: label, reason: `Read from T3 Code ${label}.`, accounts: matched };
  } catch {
    return none('T3 Code returned a usage report Conclave cannot read.', label);
  }
}
