import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildChildEnv,
  checkRecursionGuard,
  sanitizeDiagnostics,
  spawnBoundedSubprocess,
} from '../sandbox.js';
import type {
  AdapterResult,
  QuotaPoolStatus,
  ReachableModel,
} from '../types.js';
import type { AdapterDoctorReport, InvokeRequest, ModelAdapter } from './types.js';

export interface ClaudeJsonOutput {
  type?: string;
  subtype?: string;
  is_error?: boolean;
  api_error_status?: number;
  api_error_type?: string;
  api_error?: string;
  result?: string;
  structured_output?: unknown;
  duration_ms?: number;
  modelUsage?: Record<
    string,
    {
      inputTokens?: number;
      outputTokens?: number;
      cacheReadInputTokens?: number;
      cacheCreationInputTokens?: number;
      costUSD?: number;
    }
  >;
}

/**
 * Parse Claude Code's human-readable reset notice when unambiguous, e.g.:
 * "You've hit your 5-hour limit · resets 5:20am (Europe/Tallinn)"
 * Returns ISO string or null if ambiguous / unparseable.
 */
export function parseClaudeResetTime(message: string, now = new Date()): string | null {
  const match = message.match(/resets\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)\s*\(([A-Za-z_]+\/[A-Za-z0-9_+-]+)\)/i);
  if (!match) return null;
  let hour = Number(match[1]);
  const minute = Number(match[2] ?? '0');
  const ampm = match[3]!.toLowerCase();
  const timeZone = match[4]!;

  if (hour < 1 || hour > 12 || minute < 0 || minute > 59) return null;
  if (ampm === 'pm' && hour !== 12) hour += 12;
  if (ampm === 'am' && hour === 12) hour = 0;

  try {
    // Validate IANA timezone & find next matching wall clock within 24h
    const fmt = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hour12: false,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });

    // Probe in 1-minute increments? Faster: binary/coarse hour scan across next 26 hours
    const baseMs = Math.floor(now.getTime() / 60_000) * 60_000;
    for (let offsetMin = 1; offsetMin <= 26 * 60; offsetMin++) {
      const candidate = new Date(baseMs + offsetMin * 60_000);
      const parts = fmt.formatToParts(candidate);
      const h = Number(parts.find((p) => p.type === 'hour')?.value ?? '-1') % 24;
      const m = Number(parts.find((p) => p.type === 'minute')?.value ?? '-1');
      if (h === hour && m === minute) {
        return candidate.toISOString();
      }
    }
    return null;
  } catch {
    return null;
  }
}

export function parseClaudeJsonResult(
  stdout: string,
  stderr: string,
  exitCode: number | null,
  requestedModelId: string,
  effort: InvokeRequest['effort'],
  durationMs: number,
  now = new Date(),
): AdapterResult {
  const trimmed = stdout.trim();
  let parsed: ClaudeJsonOutput | null = null;

  // Handle single JSON object or last JSON line if verbose lines preceded it
  const lines = trimmed.split(/\r?\n/).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const candidate = JSON.parse(lines[i]!) as ClaudeJsonOutput;
      if (candidate && typeof candidate === 'object' && ('type' in candidate || 'result' in candidate)) {
        parsed = candidate;
        break;
      }
    } catch {
      continue;
    }
  }

  if (!parsed) {
    return {
      ok: false,
      route: 'claude-cli',
      requestedModelId,
      resolvedModelId: requestedModelId,
      effort,
      text: '',
      usage: { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, reasoningTokens: 0, totalTokens: 0 },
      durationMs,
      exitCode,
      errorKind: exitCode === 0 ? 'invalid_output' : 'process_crash',
      errorMessage: sanitizeDiagnostics(stderr || stdout || `Claude CLI exited with code ${exitCode}`).slice(0, 400),
      fromReplay: false,
    };
  }

  const modelUsageKeys = parsed.modelUsage ? Object.keys(parsed.modelUsage) : [];
  const resolvedModelId = modelUsageKeys[0] ?? requestedModelId;
  let inputTokens = 0;
  let outputTokens = 0;
  let cachedInputTokens = 0;
  let costUsd = 0;
  for (const u of Object.values(parsed.modelUsage ?? {})) {
    inputTokens += u.inputTokens ?? 0;
    outputTokens += u.outputTokens ?? 0;
    cachedInputTokens += u.cacheReadInputTokens ?? 0;
    costUsd += u.costUSD ?? 0;
  }

  const isRateLimit =
    parsed.api_error_status === 429 ||
    parsed.api_error_type === 'rate_limit_error' ||
    parsed.api_error === 'usage_limit_reached';

  if (parsed.is_error || exitCode !== 0 || isRateLimit) {
    const rawMsg = parsed.result || stderr || `Claude CLI error (exit ${exitCode})`;
    return {
      ok: false,
      route: 'claude-cli',
      requestedModelId,
      resolvedModelId,
      effort,
      text: '',
      usage: {
        inputTokens,
        outputTokens,
        cachedInputTokens,
        reasoningTokens: 0,
        totalTokens: inputTokens + outputTokens,
        estimatedCostUsd: costUsd > 0 ? costUsd : null,
      },
      durationMs,
      exitCode,
      errorKind: isRateLimit ? 'rate_limit' : 'process_crash',
      errorMessage: sanitizeDiagnostics(rawMsg).slice(0, 400),
      retryAfterIso: isRateLimit ? parseClaudeResetTime(rawMsg, now) : null,
      fromReplay: false,
    };
  }

  const text = typeof parsed.result === 'string' ? parsed.result : '';
  return {
    ok: true,
    route: 'claude-cli',
    requestedModelId,
    resolvedModelId,
    effort,
    text,
    structured: parsed.structured_output,
    usage: {
      inputTokens,
      outputTokens,
      cachedInputTokens,
      reasoningTokens: 0,
      totalTokens: inputTokens + outputTokens,
      estimatedCostUsd: costUsd > 0 ? costUsd : null,
    },
    durationMs,
    exitCode,
    errorKind: null,
    errorMessage: null,
    fromReplay: false,
  };
}

export class ClaudeCliAdapter implements ModelAdapter {
  readonly route = 'claude-cli' as const;
  readonly name = 'Claude Code CLI';
  readonly localSubscription = true;
  private readonly binary: string;

  constructor(binary = 'claude') {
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

  async discoverModels(): Promise<ReachableModel[]> {
    const info = await this.resolveBinaryVersion();
    if (!info.path) return [];
    // Conservative alias discovery documented in `claude --help` ('opus', 'sonnet', 'fable')
    return [
      {
        route: 'claude-cli',
        routeModelId: 'opus',
        canonicalModelId: 'anthropic/claude-opus-5.6',
        displayName: 'Claude Opus (CLI alias)',
        lab: 'Anthropic',
        effort: 'high',
        poolId: 'claude-cli:subscription',
        supportsTools: false,
        supportsVision: true,
        supportsStructuredOutput: true,
        localSubscription: true,
        verified: false,
        available: true,
      },
      {
        route: 'claude-cli',
        routeModelId: 'fable',
        canonicalModelId: 'anthropic/claude-fable-5.2',
        displayName: 'Claude Fable (CLI alias)',
        lab: 'Anthropic',
        effort: 'high',
        poolId: 'claude-cli:subscription',
        supportsTools: false,
        supportsVision: true,
        supportsStructuredOutput: true,
        localSubscription: true,
        verified: false,
        available: true,
      },
      {
        route: 'claude-cli',
        routeModelId: 'sonnet',
        canonicalModelId: 'anthropic/claude-sonnet-5.5',
        displayName: 'Claude Sonnet (CLI alias)',
        lab: 'Anthropic',
        effort: 'high',
        poolId: 'claude-cli:subscription',
        supportsTools: false,
        supportsVision: true,
        supportsStructuredOutput: true,
        localSubscription: true,
        verified: false,
        available: true,
      },
    ];
  }

  async checkQuota(): Promise<QuotaPoolStatus[]> {
    const info = await this.resolveBinaryVersion();
    return [
      {
        poolId: 'claude-cli:subscription',
        adapterId: 'claude-cli',
        label: 'Claude Code Subscription',
        available: Boolean(info.path),
        minRemainingFraction: null, // Claude CLI does not expose a zero-cost usage endpoint
        buckets: [],
        checkedAt: new Date().toISOString(),
      },
    ];
  }

  async doctor(): Promise<AdapterDoctorReport> {
    const info = await this.resolveBinaryVersion();
    const models = info.path ? await this.discoverModels() : [];
    const pools = await this.checkQuota();
    return {
      route: 'claude-cli',
      name: this.name,
      status: info.path ? 'discovered' : 'unavailable',
      binaryPath: info.path ? sanitizeDiagnostics(info.path) : null,
      version: info.version,
      modelsDiscovered: models.length,
      pools,
      detail: info.path
        ? 'Binary discovered; isolated text mode uses --safe-mode --tools "" --permission-mode dontAsk --permission-prompts none --strict-mcp-config --no-session-persistence'
        : 'claude binary not found on PATH',
    };
  }

  async invoke(request: InvokeRequest): Promise<AdapterResult> {
    checkRecursionGuard();
    const tmpCwd = request.cwd ?? fs.mkdtempSync(path.join(os.tmpdir(), 'conclave-claude-'));
    const cleanupCwd = !request.cwd;
    const args: string[] = [
      '-p',
      '--output-format',
      'json',
      '--tools',
      '',
      '--permission-mode',
      'dontAsk',
      '--permission-prompts',
      'none',
      '--strict-mcp-config',
      '--safe-mode',
      '--no-session-persistence',
      '--model',
      request.modelId,
    ];
    if (request.effort && request.effort !== 'unknown' && request.effort !== 'none') {
      args.push('--effort', request.effort);
    }
    if (request.systemPrompt) {
      args.push('--system-prompt', request.systemPrompt);
    }
    if (request.jsonSchema) {
      args.push('--json-schema', JSON.stringify(request.jsonSchema));
    }

    request.onEvent?.({
      type: 'start',
      timestamp: new Date().toISOString(),
      route: 'claude-cli',
      requestedModel: request.modelId,
    });

    try {
      const res = await spawnBoundedSubprocess(this.binary, args, {
        cwd: tmpCwd,
        env: buildChildEnv({ CLAUDE_CODE_SAFE_MODE: '1' }),
        stdin: request.prompt,
        timeoutMs: request.timeoutMs ?? 120_000,
        signal: request.signal,
      });

      if (res.canceled) {
        return {
          ok: false,
          route: 'claude-cli',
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
          route: 'claude-cli',
          requestedModelId: request.modelId,
          resolvedModelId: request.modelId,
          effort: request.effort,
          text: '',
          usage: { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, reasoningTokens: 0, totalTokens: 0 },
          durationMs: res.durationMs,
          exitCode: res.exitCode,
          errorKind: 'timeout',
          errorMessage: `Claude CLI timed out after ${request.timeoutMs ?? 120_000}ms`,
          fromReplay: false,
        };
      }

      const parsed = parseClaudeJsonResult(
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
