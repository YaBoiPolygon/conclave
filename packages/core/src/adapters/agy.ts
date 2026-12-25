import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveModelIdentity } from '../radar/identity.js';
import {
  buildChildEnv,
  checkRecursionGuard,
  sanitizeDiagnostics,
  spawnBoundedSubprocess,
} from '../sandbox.js';
import type {
  AdapterResult,
  EffortLevel,
  QuotaBucket,
  QuotaPoolStatus,
  ReachableModel,
} from '../types.js';
import { MIN_AGY_POOL_FRACTION } from '../quota.js';
import type { AdapterDoctorReport, InvokeRequest, ModelAdapter } from './types.js';

export function agyPoolForModel(routeModelId: string): string {
  const lower = routeModelId.toLowerCase();
  if (lower.startsWith('claude') || lower.startsWith('gpt')) {
    return 'agy-cli:3p';
  }
  return 'agy-cli:gemini';
}

/**
 * Strip terminal spinner frames (\r...Fetching available models...) and ANSI
 * escape sequences before parsing `agy models`.
 */
export function parseAgyModelsOutput(raw: string): ReachableModel[] {
  const cleaned = raw
    .replace(/\x1b\[[0-9;]*[A-Za-z]/g, '') // eslint-disable-line no-control-regex
    .split(/\r?\n/)
    .map((line) => {
      const parts = line.split('\r');
      return parts[parts.length - 1]!.trim();
    })
    .filter(Boolean);

  const models: ReachableModel[] = [];
  for (const line of cleaned) {
    if (/fetching available models/i.test(line)) continue;
    const match = line.match(/^([a-z0-9._-]+)(?:\t+|\s{2,})(.+)$/i);
    if (!match?.[1] || !match[2]) continue;
    const slug = match[1].trim();
    const displayName = match[2].trim();
    // Skip internal orchestrator meta-entries from direct model routing
    if (slug.includes('orchestrator')) continue;

    const resolved = resolveModelIdentity(slug);
    const poolId = agyPoolForModel(slug);

    models.push({
      route: 'agy-cli',
      routeModelId: slug,
      canonicalModelId: resolved.canonicalId ?? `agy/${slug}`,
      displayName,
      lab: resolved.lab,
      effort: resolved.effort,
      poolId,
      supportsTools: false,
      supportsVision: true,
      supportsStructuredOutput: true,
      localSubscription: true,
      verified: false,
      available: true,
    });
  }
  return models;
}

export function parseAgyUsageJson(raw: string, now = new Date()): QuotaPoolStatus[] {
  const parsed = JSON.parse(raw) as {
    status?: string;
    command?: {
      data?: {
        groups?: Array<{
          name?: string;
          buckets?: Array<{
            id?: string;
            window?: string;
            remaining_fraction?: number;
            reset_time?: string;
            description?: string;
          }>;
        }>;
      };
    };
  };

  const groups = parsed.command?.data?.groups ?? [];
  const pools: QuotaPoolStatus[] = [];

  for (const g of groups) {
    const name = g.name ?? 'Unknown';
    const is3p = /claude|gpt|3p/i.test(name);
    const poolId = is3p ? 'agy-cli:3p' : 'agy-cli:gemini';
    const buckets: QuotaBucket[] = (g.buckets ?? []).map((b) => ({
      id: b.id ?? 'unknown',
      window: b.window ?? 'unknown',
      remainingFraction:
        typeof b.remaining_fraction === 'number' && Number.isFinite(b.remaining_fraction)
          ? Math.max(0, Math.min(1, b.remaining_fraction))
          : null,
      resetAt: b.reset_time ?? null,
      description: b.description,
    }));

    const fractions = buckets
      .map((b) => b.remainingFraction)
      .filter((f): f is number => f !== null);
    const minFraction = fractions.length > 0 ? Math.min(...fractions) : null;
    const exhaustedBucket = buckets.find((b) => b.remainingFraction !== null && b.remainingFraction < MIN_AGY_POOL_FRACTION);

    pools.push({
      poolId,
      adapterId: 'agy-cli',
      label: `Antigravity: ${name}`,
      available: minFraction !== null && minFraction >= MIN_AGY_POOL_FRACTION,
      minRemainingFraction: minFraction !== null ? Number(minFraction.toFixed(4)) : null,
      buckets,
      cooldownUntil: exhaustedBucket?.resetAt ?? null,
      cooldownReason: exhaustedBucket
        ? `Bucket ${exhaustedBucket.id} at ${Math.round((exhaustedBucket.remainingFraction ?? 0) * 100)}% (< 15% safety floor)`
        : null,
      checkedAt: now.toISOString(),
    });
  }

  return pools;
}

export function parseAgyJsonResult(
  stdout: string,
  stderr: string,
  exitCode: number | null,
  requestedModelId: string,
  effort: EffortLevel,
  durationMs: number,
): AdapterResult {
  let parsed: {
    status?: string;
    response?: string;
    duration_seconds?: number;
    num_turns?: number;
    error?: string;
    usage?: {
      input_tokens?: number;
      output_tokens?: number;
      thinking_tokens?: number;
      cache_read_tokens?: number;
      total_tokens?: number;
    };
  } | null = null;

  const lines = stdout.trim().split(/\r?\n/).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const obj = JSON.parse(lines[i]!);
      if (obj && typeof obj === 'object' && ('status' in obj || 'response' in obj)) {
        parsed = obj;
        break;
      }
    } catch {
      continue;
    }
  }

  if (!parsed) {
    return {
      ok: false,
      route: 'agy-cli',
      requestedModelId,
      resolvedModelId: requestedModelId,
      effort,
      text: '',
      usage: { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, reasoningTokens: 0, totalTokens: 0 },
      durationMs,
      exitCode,
      errorKind: exitCode === 0 ? 'invalid_output' : 'process_crash',
      errorMessage: sanitizeDiagnostics(stderr || stdout || `agy exited ${exitCode}`).slice(0, 400),
      fromReplay: false,
    };
  }

  const u = parsed.usage ?? {};
  const usage = {
    inputTokens: u.input_tokens ?? 0,
    outputTokens: u.output_tokens ?? 0,
    cachedInputTokens: u.cache_read_tokens ?? 0,
    reasoningTokens: u.thinking_tokens ?? 0,
    totalTokens: u.total_tokens ?? (u.input_tokens ?? 0) + (u.output_tokens ?? 0),
  };

  if (parsed.status !== 'SUCCESS' || exitCode !== 0) {
    const rawMsg = parsed.error || parsed.response || stderr || `agy status=${parsed.status ?? 'UNKNOWN'}`;
    const isRateLimit = /429|quota|rate[_\s-]?limit|limit reached/i.test(rawMsg);
    return {
      ok: false,
      route: 'agy-cli',
      requestedModelId,
      resolvedModelId: requestedModelId,
      effort,
      text: '',
      usage,
      durationMs,
      exitCode,
      errorKind: isRateLimit ? 'rate_limit' : 'process_crash',
      errorMessage: sanitizeDiagnostics(rawMsg).slice(0, 400),
      fromReplay: false,
    };
  }

  const text = (parsed.response ?? '').trim();
  let structured: unknown = undefined;
  if (text.startsWith('{') || text.startsWith('[')) {
    try {
      structured = JSON.parse(text);
    } catch {
      // plain text
    }
  }

  return {
    ok: true,
    route: 'agy-cli',
    requestedModelId,
    resolvedModelId: requestedModelId,
    effort,
    text,
    structured,
    usage,
    durationMs,
    exitCode,
    errorKind: null,
    errorMessage: null,
    fromReplay: false,
  };
}

export class AgyCliAdapter implements ModelAdapter {
  readonly route = 'agy-cli' as const;
  readonly name = 'Antigravity CLI (agy)';
  readonly localSubscription = true;
  private readonly binary: string;

  constructor(binary = 'agy') {
    this.binary = binary;
  }

  private async resolveBinaryVersion(): Promise<{ path: string | null; version: string | null }> {
    try {
      const which = await spawnBoundedSubprocess('which', [this.binary], {
        cwd: os.tmpdir(),
        timeoutMs: 4000,
      });
      const binPath = which.exitCode === 0 ? which.stdout.trim() : null;
      if (!binPath) return { path: null, version: null };
      const ver = await spawnBoundedSubprocess(binPath, ['--version'], {
        cwd: os.tmpdir(),
        timeoutMs: 6000,
      });
      return {
        path: binPath,
        version: ver.exitCode === 0 ? ver.stdout.trim() : null,
      };
    } catch {
      return { path: null, version: null };
    }
  }

  async checkQuota(): Promise<QuotaPoolStatus[]> {
    const info = await this.resolveBinaryVersion();
    if (!info.path) return [];
    const res = await spawnBoundedSubprocess(info.path, ['usage', '--json'], {
      cwd: os.tmpdir(),
      timeoutMs: 25_000,
      detachedProcessGroup: false, // do not disturb shared agy server process group
    });
    if (res.exitCode !== 0) {
      return [
        {
          poolId: 'agy-cli:gemini',
          adapterId: 'agy-cli',
          label: 'Antigravity Gemini Models (quota unavailable)',
          available: false,
          minRemainingFraction: null,
          buckets: [],
          cooldownReason: 'Fresh quota unavailable; conservative block active',
          checkedAt: new Date().toISOString(),
        },
        {
          poolId: 'agy-cli:3p',
          adapterId: 'agy-cli',
          label: 'Antigravity Claude & GPT Models (quota unavailable)',
          available: false,
          minRemainingFraction: null,
          buckets: [],
          cooldownReason: 'Fresh quota unavailable; conservative block active',
          checkedAt: new Date().toISOString(),
        },
      ];
    }
    try {
      return parseAgyUsageJson(res.stdout);
    } catch {
      return [];
    }
  }

  async discoverModels(): Promise<ReachableModel[]> {
    const info = await this.resolveBinaryVersion();
    if (!info.path) return [];
    const [modelsRes, pools] = await Promise.all([
      spawnBoundedSubprocess(info.path, ['models'], {
        cwd: os.tmpdir(),
        timeoutMs: 25_000,
        detachedProcessGroup: false,
      }),
      this.checkQuota(),
    ]);
    if (modelsRes.exitCode !== 0) return [];
    const poolMap = new Map(pools.map((p) => [p.poolId, p]));
    const parsed = parseAgyModelsOutput(modelsRes.stdout);
    return parsed.map((m) => {
      const pool = poolMap.get(m.poolId);
      if (pool && !pool.available) {
        return {
          ...m,
          available: false,
          unavailableReason: pool.cooldownReason ?? 'Quota pool below 15% safety floor',
        };
      }
      return m;
    });
  }

  async doctor(): Promise<AdapterDoctorReport> {
    const info = await this.resolveBinaryVersion();
    if (!info.path) {
      return {
        route: 'agy-cli',
        name: this.name,
        status: 'unavailable',
        binaryPath: null,
        version: null,
        modelsDiscovered: 0,
        pools: [],
        detail: 'agy binary not found on PATH',
      };
    }
    const pools = await this.checkQuota();
    const modelsRes = await spawnBoundedSubprocess(info.path, ['models'], {
      cwd: os.tmpdir(),
      timeoutMs: 25_000,
      detachedProcessGroup: false,
    });
    const models = modelsRes.exitCode === 0 ? parseAgyModelsOutput(modelsRes.stdout) : [];
    const anyPoolAvailable = pools.some((p) => p.available);

    return {
      route: 'agy-cli',
      name: this.name,
      status: anyPoolAvailable ? 'discovered' : 'blocked',
      binaryPath: sanitizeDiagnostics(info.path),
      version: info.version,
      modelsDiscovered: models.length,
      pools,
      detail: anyPoolAvailable
        ? `Discovered ${models.length} models across ${pools.length} quota pools (15% floor enforced)`
        : 'Discovered binary but all quota pools are unavailable or below 15% safety floor',
    };
  }

  async invoke(request: InvokeRequest): Promise<AdapterResult> {
    checkRecursionGuard();
    // Always recheck live agy quota before invoking!
    const pools = await this.checkQuota();
    const poolId = agyPoolForModel(request.modelId);
    const pool = pools.find((p) => p.poolId === poolId);
    if (!pool || !pool.available || pool.minRemainingFraction === null || pool.minRemainingFraction < MIN_AGY_POOL_FRACTION) {
      return {
        ok: false,
        route: 'agy-cli',
        requestedModelId: request.modelId,
        resolvedModelId: request.modelId,
        effort: request.effort,
        text: '',
        usage: { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, reasoningTokens: 0, totalTokens: 0 },
        durationMs: 0,
        exitCode: null,
        errorKind: 'quota_exhausted',
        errorMessage: pool?.cooldownReason ?? `Antigravity pool ${poolId} unavailable or below 15% floor`,
        retryAfterIso: pool?.cooldownUntil ?? null,
        fromReplay: false,
      };
    }

    const tmpCwd = request.cwd ?? fs.mkdtempSync(path.join(os.tmpdir(), 'conclave-agy-'));
    const cleanupCwd = !request.cwd;
    const fullPrompt = request.systemPrompt
      ? `${request.systemPrompt}\n\n---\n\n${request.prompt}`
      : request.prompt;

    const printTimeoutSec = Math.max(30, Math.min(180, Math.floor(((request.timeoutMs ?? 150_000) - 10_000) / 1000)));
    const args: string[] = [
      '-p',
      fullPrompt,
      '--output-format',
      'json',
      '--model',
      request.modelId,
      '--print-timeout',
      `${printTimeoutSec}s`,
      '--disable-slash-commands',
      '--sandbox',
    ];
    if (request.jsonSchema) {
      args.push('--json-schema', JSON.stringify(request.jsonSchema));
    }

    request.onEvent?.({
      type: 'start',
      timestamp: new Date().toISOString(),
      route: 'agy-cli',
      requestedModel: request.modelId,
    });

    try {
      const res = await spawnBoundedSubprocess(this.binary, args, {
        cwd: tmpCwd,
        env: buildChildEnv(),
        timeoutMs: request.timeoutMs ?? 170_000,
        signal: request.signal,
        detachedProcessGroup: false, // never SIGKILL unrelated shared agy server
      });

      if (res.canceled) {
        return {
          ok: false,
          route: 'agy-cli',
          requestedModelId: request.modelId,
          resolvedModelId: request.modelId,
          effort: request.effort,
          text: '',
          usage: { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, reasoningTokens: 0, totalTokens: 0 },
          durationMs: res.durationMs,
          exitCode: res.exitCode,
          errorKind: 'canceled',
          errorMessage: 'Invocation canceled by caller',
          fromReplay: false,
        };
      }
      if (res.timedOut) {
        return {
          ok: false,
          route: 'agy-cli',
          requestedModelId: request.modelId,
          resolvedModelId: request.modelId,
          effort: request.effort,
          text: '',
          usage: { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, reasoningTokens: 0, totalTokens: 0 },
          durationMs: res.durationMs,
          exitCode: res.exitCode,
          errorKind: 'timeout',
          errorMessage: `agy timed out after ${request.timeoutMs ?? 170_000}ms`,
          fromReplay: false,
        };
      }

      const parsed = parseAgyJsonResult(
        res.stdout,
        res.stderr,
        res.exitCode,
        request.modelId,
        request.effort,
        res.durationMs,
      );
      if (parsed.ok && parsed.text) {
        request.onEvent?.({ type: 'delta', timestamp: new Date().toISOString(), text: parsed.text });
      }
      request.onEvent?.({ type: 'complete', timestamp: new Date().toISOString(), ok: parsed.ok });
      return parsed;
    } finally {
      if (cleanupCwd) {
        fs.rmSync(tmpCwd, { recursive: true, force: true });
      }
    }
  }
}
