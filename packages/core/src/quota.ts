import path from 'node:path';
import {
  getConclavePaths,
  readJsonIfExists,
  withFileLock,
  writeJsonAtomic,
} from './storage.js';
import type { QuotaPoolStatus, RouteKind } from './types.js';

export interface NightlyBudgetLimits {
  'claude-cli': number;
  'codex-cli': number;
  'agy-cli': number;
  'openrouter-api': number;
  'openai-compat-api': number;
}

export const DEFAULT_NIGHTLY_LIMITS: NightlyBudgetLimits = {
  'claude-cli': 30,
  'codex-cli': 30,
  'agy-cli': 80,
  'openrouter-api': 0, // disabled by default
  'openai-compat-api': 0,
};

export interface QuotaCooldown {
  poolId: string;
  adapter: RouteKind;
  untilIso: string | null;
  reason: string;
  recordedAt: string;
}

export interface BudgetLedgerEntry {
  callId: string;
  adapter: RouteKind;
  poolId: string;
  modelId: string;
  reason: string;
  timestamp: string;
  outcome?: 'pending' | 'ok' | 'rate_limited' | 'error';
}

export interface QuotaLedgerState {
  schemaVersion: '1.0.0';
  dateKey: string;
  limits: NightlyBudgetLimits;
  counts: Record<string, number>;
  cooldowns: Record<string, QuotaCooldown>;
  lastObservedPools: Record<string, QuotaPoolStatus>;
  entries: BudgetLedgerEntry[];
}

export const MIN_AGY_POOL_FRACTION = 0.15;

function todayKey(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

function defaultLedger(dateKey: string, limits = DEFAULT_NIGHTLY_LIMITS): QuotaLedgerState {
  return {
    schemaVersion: '1.0.0',
    dateKey,
    limits: { ...limits },
    counts: {},
    cooldowns: {},
    lastObservedPools: {},
    entries: [],
  };
}

export function readQuotaLedger(homeDir?: string, now = new Date()): QuotaLedgerState {
  const paths = getConclavePaths(homeDir);
  const existing = readJsonIfExists<QuotaLedgerState>(paths.quotaLedgerPath);
  const key = todayKey(now);
  if (!existing || existing.dateKey !== key) {
    return defaultLedger(key);
  }
  return existing;
}

export async function updateQuotaPoolSnapshot(
  pools: QuotaPoolStatus[],
  options: { homeDir?: string; now?: Date } = {},
): Promise<QuotaLedgerState> {
  const paths = getConclavePaths(options.homeDir);
  const lockPath = path.join(paths.quotaDir, '.ledger.lock');
  return withFileLock(lockPath, async () => {
    const ledger = readQuotaLedger(options.homeDir, options.now);
    for (const pool of pools) {
      ledger.lastObservedPools[pool.poolId] = pool;
      if (!pool.available && pool.cooldownUntil) {
        ledger.cooldowns[pool.poolId] = {
          poolId: pool.poolId,
          adapter: pool.adapterId,
          untilIso: pool.cooldownUntil,
          reason: pool.cooldownReason ?? 'Pool unavailable',
          recordedAt: (options.now ?? new Date()).toISOString(),
        };
      }
    }
    writeJsonAtomic(paths.quotaLedgerPath, ledger);
    return ledger;
  });
}

export async function recordAdapterCooldown(
  adapter: RouteKind,
  poolId: string,
  untilIso: string | null,
  reason: string,
  options: { homeDir?: string; now?: Date } = {},
): Promise<void> {
  const paths = getConclavePaths(options.homeDir);
  const lockPath = path.join(paths.quotaDir, '.ledger.lock');
  await withFileLock(lockPath, async () => {
    const ledger = readQuotaLedger(options.homeDir, options.now);
    ledger.cooldowns[poolId] = {
      poolId,
      adapter,
      untilIso,
      reason,
      recordedAt: (options.now ?? new Date()).toISOString(),
    };
    writeJsonAtomic(paths.quotaLedgerPath, ledger);
  });
}

export function checkPoolEligibility(
  ledger: QuotaLedgerState,
  adapter: RouteKind,
  poolId: string,
  now = new Date(),
): { eligible: boolean; reason: string | null } {
  if (adapter === 'mock' || adapter === 'replay') {
    return { eligible: true, reason: null };
  }

  const limit = (ledger.limits as unknown as Record<string, number>)[adapter] ?? 0;
  const used = ledger.counts[adapter] ?? 0;
  if (limit <= 0) {
    return { eligible: false, reason: `Adapter ${adapter} has 0 nightly call ceiling (disabled)` };
  }
  if (used >= limit) {
    return { eligible: false, reason: `Nightly call ceiling reached for ${adapter} (${used}/${limit})` };
  }

  const cooldown = ledger.cooldowns[poolId];
  if (cooldown) {
    if (!cooldown.untilIso) {
      return { eligible: false, reason: `Pool ${poolId} in unknown-reset cooldown: ${cooldown.reason}` };
    }
    if (Date.parse(cooldown.untilIso) > now.getTime()) {
      return {
        eligible: false,
        reason: `Pool ${poolId} in cooldown until ${cooldown.untilIso} (${cooldown.reason})`,
      };
    }
  }

  const pool = ledger.lastObservedPools[poolId];
  if (adapter === 'agy-cli' && pool) {
    if (!pool.available) {
      return { eligible: false, reason: `Pool ${poolId} unavailable: ${pool.cooldownReason ?? 'exhausted'}` };
    }
    if (pool.minRemainingFraction === null || pool.minRemainingFraction < MIN_AGY_POOL_FRACTION) {
      const pct = pool.minRemainingFraction === null ? 'unknown' : `${Math.round(pool.minRemainingFraction * 100)}%`;
      return {
        eligible: false,
        reason: `Pool ${poolId} below 15% safety floor (remaining: ${pct})`,
      };
    }
  }

  return { eligible: true, reason: null };
}

export async function reserveAdapterCall(params: {
  callId: string;
  adapter: RouteKind;
  poolId: string;
  modelId: string;
  reason: string;
  homeDir?: string;
  now?: Date;
  limitsOverride?: Partial<NightlyBudgetLimits>;
}): Promise<{ reserved: boolean; reason: string | null; used: number; limit: number }> {
  if (params.adapter === 'mock' || params.adapter === 'replay') {
    return { reserved: true, reason: null, used: 0, limit: Number.POSITIVE_INFINITY };
  }

  const paths = getConclavePaths(params.homeDir);
  const lockPath = path.join(paths.quotaDir, '.ledger.lock');
  const now = params.now ?? new Date();

  return withFileLock(lockPath, async () => {
    const ledger = readQuotaLedger(params.homeDir, now);
    if (params.limitsOverride) {
      ledger.limits = { ...ledger.limits, ...params.limitsOverride };
    }

    const check = checkPoolEligibility(ledger, params.adapter, params.poolId, now);
    const limit = (ledger.limits as unknown as Record<string, number>)[params.adapter] ?? 0;
    const used = ledger.counts[params.adapter] ?? 0;
    if (!check.eligible) {
      return { reserved: false, reason: check.reason, used, limit };
    }

    ledger.counts[params.adapter] = used + 1;
    ledger.entries.push({
      callId: params.callId,
      adapter: params.adapter,
      poolId: params.poolId,
      modelId: params.modelId,
      reason: params.reason,
      timestamp: now.toISOString(),
      outcome: 'pending',
    });
    if (ledger.entries.length > 500) {
      ledger.entries = ledger.entries.slice(-500);
    }
    writeJsonAtomic(paths.quotaLedgerPath, ledger);
    return { reserved: true, reason: null, used: used + 1, limit };
  });
}

export async function finalizeAdapterCall(params: {
  callId: string;
  outcome: 'ok' | 'rate_limited' | 'error';
  homeDir?: string;
  now?: Date;
}): Promise<void> {
  const paths = getConclavePaths(params.homeDir);
  const lockPath = path.join(paths.quotaDir, '.ledger.lock');
  await withFileLock(lockPath, async () => {
    const ledger = readQuotaLedger(params.homeDir, params.now);
    const entry = ledger.entries.find((e) => e.callId === params.callId);
    if (entry) {
      entry.outcome = params.outcome;
      writeJsonAtomic(paths.quotaLedgerPath, ledger);
    }
  });
}
