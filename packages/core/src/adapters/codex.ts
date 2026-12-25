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
  QuotaPoolStatus,
  ReachableModel,
} from '../types.js';
import type { AdapterDoctorReport, InvokeRequest, ModelAdapter } from './types.js';

export function parseCodexDebugModels(rawJson: string): ReachableModel[] {
  const parsed = JSON.parse(rawJson) as {
    models?: Array<{
      slug?: string;
      display_name?: string;
      visibility?: string;
      default_reasoning_level?: string;
      supported_reasoning_levels?: Array<{ effort?: string }>;
    }>;
  };
  const models: ReachableModel[] = [];

  for (const m of parsed.models ?? []) {
    // Do NOT advertise hidden models
    if (m.visibility !== 'list' || !m.slug) continue;
    const resolved = resolveModelIdentity(m.slug, { labHint: 'OpenAI' });
    const supported = (m.supported_reasoning_levels ?? [])
      .map((x) => x.effort)
      .filter((e): e is string => Boolean(e));
    const defaultEffort: EffortLevel = supported.includes('high')
      ? 'high'
      : supported.includes('medium')
        ? 'medium'
        : 'low';

    models.push({
      route: 'codex-cli',
      routeModelId: m.slug,
      canonicalModelId: resolved.canonicalId ?? `openai/${m.slug}`,
      displayName: m.display_name ?? m.slug,
      lab: 'OpenAI',
      effort: defaultEffort,
      poolId: 'codex-cli:subscription',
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

export function parseCodexJsonlResult(
  stdout: string,
  stderr: string,
  exitCode: number | null,
  lastMessageFileContent: string | null,
  requestedModelId: string,
  effort: EffortLevel,
  durationMs: number,
): AdapterResult {
  let finalMessage = '';
  let inputTokens = 0;
  let cachedInputTokens = 0;
  let outputTokens = 0;
  let reasoningTokens = 0;
  let errorMessage: string | null = null;
  let isRateLimit = false;
  let sawTurnCompleted = false;

  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let ev: Record<string, unknown>;
    try {
      ev = JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      continue;
    }

    const type = ev.type;
    if (type === 'item.completed' && ev.item && typeof ev.item === 'object') {
      const item = ev.item as Record<string, unknown>;
      if (item.type === 'agent_message' && typeof item.text === 'string') {
        if (item.phase === 'final_answer' || !finalMessage) {
          finalMessage = item.text;
        }
      }
    } else if (type === 'turn.completed' && ev.usage && typeof ev.usage === 'object') {
      sawTurnCompleted = true;
      const u = ev.usage as Record<string, unknown>;
      inputTokens += typeof u.input_tokens === 'number' ? u.input_tokens : 0;
      cachedInputTokens += typeof u.cached_input_tokens === 'number' ? u.cached_input_tokens : 0;
      outputTokens += typeof u.output_tokens === 'number' ? u.output_tokens : 0;
      reasoningTokens += typeof u.reasoning_output_tokens === 'number' ? u.reasoning_output_tokens : 0;
    } else if (type === 'error' || type === 'turn.failed') {
      const msg =
        (typeof ev.message === 'string' && ev.message) ||
        (ev.error && typeof ev.error === 'object' && typeof (ev.error as Record<string, unknown>).message === 'string'
          ? String((ev.error as Record<string, unknown>).message)
          : JSON.stringify(ev));
      errorMessage = msg;
      if (/429|rate[_\s-]?limit|usage[_\s-]?limit|quota/i.test(msg)) {
        isRateLimit = true;
      }
    }
    // Tolerate unknown event types cleanly
  }

  const text = (lastMessageFileContent && lastMessageFileContent.trim().length > 0
    ? lastMessageFileContent
    : finalMessage
  ).trim();

  if (/429|rate[_\s-]?limit|usage[_\s-]?limit|quota/i.test(stderr)) {
    isRateLimit = true;
  }

  const ok = exitCode === 0 && !errorMessage && (sawTurnCompleted || text.length > 0);
  if (!ok) {
    return {
      ok: false,
      route: 'codex-cli',
      requestedModelId,
      resolvedModelId: requestedModelId,
      effort,
      text: '',
      usage: {
        inputTokens,
        outputTokens,
        cachedInputTokens,
        reasoningTokens,
        totalTokens: inputTokens + outputTokens,
      },
      durationMs,
      exitCode,
      errorKind: isRateLimit ? 'rate_limit' : exitCode === 0 ? 'invalid_output' : 'process_crash',
      errorMessage: sanitizeDiagnostics(errorMessage || stderr || `Codex exited ${exitCode}`).slice(0, 400),
      fromReplay: false,
    };
  }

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
    route: 'codex-cli',
    requestedModelId,
    resolvedModelId: requestedModelId,
    effort,
    text,
    structured,
    usage: {
      inputTokens,
      outputTokens,
      cachedInputTokens,
      reasoningTokens,
      totalTokens: inputTokens + outputTokens,
    },
    durationMs,
    exitCode,
    errorKind: null,
    errorMessage: null,
    fromReplay: false,
  };
}

export class CodexCliAdapter implements ModelAdapter {
  readonly route = 'codex-cli' as const;
  readonly name = 'Codex CLI';
  readonly localSubscription = true;
  private readonly binary: string;

  constructor(binary = 'codex') {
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
    const res = await spawnBoundedSubprocess(info.path, ['debug', 'models'], {
      cwd: os.tmpdir(),
      timeoutMs: 12_000,
      maxStdoutBytes: 4 * 1024 * 1024,
    });
    if (res.exitCode !== 0) return [];
    try {
      return parseCodexDebugModels(res.stdout);
    } catch {
      return [];
    }
  }

  async checkQuota(): Promise<QuotaPoolStatus[]> {
    const info = await this.resolveBinaryVersion();
    return [
      {
        poolId: 'codex-cli:subscription',
        adapterId: 'codex-cli',
        label: 'Codex Subscription',
        available: Boolean(info.path),
        minRemainingFraction: null,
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
      route: 'codex-cli',
      name: this.name,
      status: info.path ? 'discovered' : 'unavailable',
      binaryPath: info.path ? sanitizeDiagnostics(info.path) : null,
      version: info.version,
      modelsDiscovered: models.length,
      pools,
      detail: info.path
        ? `Binary discovered (${models.length} visible models); uses codex exec --json --ephemeral --skip-git-repo-check --ignore-user-config -s read-only`
        : 'codex binary not found on PATH',
    };
  }

  async invoke(request: InvokeRequest): Promise<AdapterResult> {
    checkRecursionGuard();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'conclave-codex-'));
    const privateCwd = request.cwd ?? path.join(tmpDir, 'work');
    if (!request.cwd) fs.mkdirSync(privateCwd, { recursive: true });
    const outFile = path.join(tmpDir, 'last-message.txt');
    let schemaFile: string | null = null;

    const args: string[] = [
      'exec',
      '--json',
      '--ephemeral',
      '--skip-git-repo-check',
      '--ignore-user-config',
      '-s',
      'read-only',
      '-C',
      privateCwd,
      '-o',
      outFile,
      '-m',
      request.modelId,
    ];
    if (request.effort && request.effort !== 'unknown' && request.effort !== 'none') {
      args.push('-c', `model_reasoning_effort="${request.effort}"`);
    }
    if (request.jsonSchema) {
      schemaFile = path.join(tmpDir, 'schema.json');
      fs.writeFileSync(schemaFile, JSON.stringify(request.jsonSchema, null, 2), { mode: 0o600 });
      args.push('--output-schema', schemaFile);
    }
    args.push('-');

    const fullPrompt = request.systemPrompt
      ? `${request.systemPrompt}\n\n---\n\n${request.prompt}`
      : request.prompt;

    request.onEvent?.({
      type: 'start',
      timestamp: new Date().toISOString(),
      route: 'codex-cli',
      requestedModel: request.modelId,
    });

    try {
      const res = await spawnBoundedSubprocess(this.binary, args, {
        cwd: privateCwd,
        env: buildChildEnv(),
        stdin: fullPrompt,
        timeoutMs: request.timeoutMs ?? 150_000,
        signal: request.signal,
      });

      if (res.canceled) {
        return {
          ok: false,
          route: 'codex-cli',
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
          route: 'codex-cli',
          requestedModelId: request.modelId,
          resolvedModelId: request.modelId,
          effort: request.effort,
          text: '',
          usage: { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, reasoningTokens: 0, totalTokens: 0 },
          durationMs: res.durationMs,
          exitCode: res.exitCode,
          errorKind: 'timeout',
          errorMessage: `Codex CLI timed out after ${request.timeoutMs ?? 150_000}ms`,
          fromReplay: false,
        };
      }

      const fileOut = fs.existsSync(outFile) ? fs.readFileSync(outFile, 'utf8') : null;
      const parsed = parseCodexJsonlResult(
        res.stdout,
        res.stderr,
        res.exitCode,
        fileOut,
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
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }
}
