import { sanitizeDiagnostics } from '../sandbox.js';
import type { AdapterResult, QuotaPoolStatus, ReachableModel } from '../types.js';
import type { AdapterDoctorReport, InvokeRequest, ModelAdapter } from './types.js';

export interface RemoteApiConfig {
  enabled: boolean;
  baseUrl: string;
  apiKeyEnvVar: string;
  maxSpendUsd: number;
  models: Array<{ routeModelId: string; canonicalModelId: string; displayName: string; lab: string }>;
}

/**
 * Optional OpenRouter / OpenAI-compatible remote chat completions adapter.
 * STRICT POLICY: Disabled by default. Requires explicit `enabled: true`,
 * `CONCLAVE_ALLOW_REMOTE_API=1`, a configured API key env var, and an explicit
 * positive spend limit. Never automatically invoked on subscription failover.
 */
export class RemoteApiAdapter implements ModelAdapter {
  readonly route: 'openrouter-api' | 'openai-compat-api';
  readonly name: string;
  readonly localSubscription = false;
  private readonly cfg: RemoteApiConfig;
  private spentUsd = 0;

  constructor(route: 'openrouter-api' | 'openai-compat-api', cfg: Partial<RemoteApiConfig> = {}) {
    this.route = route;
    this.name = route === 'openrouter-api' ? 'OpenRouter API (opt-in)' : 'OpenAI-Compatible API (opt-in)';
    this.cfg = {
      enabled: cfg.enabled ?? false,
      baseUrl: cfg.baseUrl ?? 'https://openrouter.ai/api/v1',
      apiKeyEnvVar: cfg.apiKeyEnvVar ?? (route === 'openrouter-api' ? 'OPENROUTER_API_KEY' : 'OPENAI_API_KEY'),
      maxSpendUsd: cfg.maxSpendUsd ?? 0,
      models: cfg.models ?? [],
    };
  }

  private isAuthorized(): { ok: boolean; reason: string } {
    if (!this.cfg.enabled) {
      return { ok: false, reason: 'Remote API adapter is disabled by default' };
    }
    if (process.env.CONCLAVE_ALLOW_REMOTE_API !== '1') {
      return { ok: false, reason: 'Set CONCLAVE_ALLOW_REMOTE_API=1 to authorize remote API spend' };
    }
    if (process.env.CONCLAVE_OFFLINE_ONLY === '1') {
      return { ok: false, reason: 'Blocked by CONCLAVE_OFFLINE_ONLY=1' };
    }
    if (this.cfg.maxSpendUsd <= 0) {
      return { ok: false, reason: 'Explicit positive maxSpendUsd limit is required' };
    }
    if (this.spentUsd >= this.cfg.maxSpendUsd) {
      return { ok: false, reason: `Spend ceiling reached ($${this.spentUsd.toFixed(4)} / $${this.cfg.maxSpendUsd.toFixed(2)})` };
    }
    if (!process.env[this.cfg.apiKeyEnvVar]) {
      return { ok: false, reason: `Missing API key in env var ${this.cfg.apiKeyEnvVar}` };
    }
    return { ok: true, reason: 'authorized' };
  }

  async discoverModels(): Promise<ReachableModel[]> {
    const auth = this.isAuthorized();
    if (!auth.ok) return [];
    return this.cfg.models.map((m) => ({
      route: this.route,
      routeModelId: m.routeModelId,
      canonicalModelId: m.canonicalModelId,
      displayName: m.displayName,
      lab: m.lab,
      effort: 'high',
      poolId: `${this.route}:billed`,
      supportsTools: true,
      supportsVision: true,
      supportsStructuredOutput: true,
      localSubscription: false,
      verified: false,
      available: true,
    }));
  }

  async checkQuota(): Promise<QuotaPoolStatus[]> {
    const auth = this.isAuthorized();
    return [
      {
        poolId: `${this.route}:billed`,
        adapterId: this.route,
        label: this.name,
        available: auth.ok,
        minRemainingFraction:
          auth.ok && this.cfg.maxSpendUsd > 0
            ? Math.max(0, (this.cfg.maxSpendUsd - this.spentUsd) / this.cfg.maxSpendUsd)
            : 0,
        buckets: [],
        cooldownReason: auth.ok ? null : auth.reason,
        checkedAt: new Date().toISOString(),
      },
    ];
  }

  async doctor(): Promise<AdapterDoctorReport> {
    const auth = this.isAuthorized();
    return {
      route: this.route,
      name: this.name,
      status: auth.ok ? 'discovered' : 'disabled',
      binaryPath: null,
      version: null,
      modelsDiscovered: auth.ok ? this.cfg.models.length : 0,
      pools: await this.checkQuota(),
      detail: auth.ok ? `Authorized with $${this.cfg.maxSpendUsd.toFixed(2)} spend cap` : auth.reason,
    };
  }

  async invoke(request: InvokeRequest): Promise<AdapterResult> {
    const started = Date.now();
    const auth = this.isAuthorized();
    if (!auth.ok) {
      return {
        ok: false,
        route: this.route,
        requestedModelId: request.modelId,
        resolvedModelId: request.modelId,
        effort: request.effort,
        text: '',
        usage: { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, reasoningTokens: 0, totalTokens: 0 },
        durationMs: 0,
        exitCode: null,
        errorKind: 'policy_blocked',
        errorMessage: auth.reason,
        fromReplay: false,
      };
    }

    const apiKey = process.env[this.cfg.apiKeyEnvVar]!;
    const controller = new AbortController();
    const timeoutMs = request.timeoutMs ?? 60_000;
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const onAbort = () => controller.abort();
    request.signal?.addEventListener('abort', onAbort, { once: true });

    try {
      const body: Record<string, unknown> = {
        model: request.modelId,
        messages: [
          ...(request.systemPrompt ? [{ role: 'system', content: request.systemPrompt }] : []),
          { role: 'user', content: request.prompt },
        ],
        max_tokens: 4096,
      };
      if (request.jsonSchema) {
        body.response_format = {
          type: 'json_schema',
          json_schema: { name: 'conclave_output', strict: true, schema: request.jsonSchema },
        };
      }

      const res = await fetch(`${this.cfg.baseUrl.replace(/\/$/, '')}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
          'HTTP-Referer': 'https://github.com/YaBoiPolygon/conclave',
          'X-Title': 'Conclave',
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      const rawText = (await res.text()).slice(0, 2 * 1024 * 1024);
      if (res.status === 429) {
        return {
          ok: false,
          route: this.route,
          requestedModelId: request.modelId,
          resolvedModelId: request.modelId,
          effort: request.effort,
          text: '',
          usage: { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, reasoningTokens: 0, totalTokens: 0 },
          durationMs: Date.now() - started,
          exitCode: 429,
          errorKind: 'rate_limit',
          errorMessage: 'Remote API HTTP 429 rate limit',
          fromReplay: false,
        };
      }
      if (!res.ok) {
        return {
          ok: false,
          route: this.route,
          requestedModelId: request.modelId,
          resolvedModelId: request.modelId,
          effort: request.effort,
          text: '',
          usage: { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, reasoningTokens: 0, totalTokens: 0 },
          durationMs: Date.now() - started,
          exitCode: res.status,
          errorKind: res.status === 401 || res.status === 403 ? 'auth' : 'process_crash',
          errorMessage: sanitizeDiagnostics(`Remote API HTTP ${res.status}: ${rawText.slice(0, 240)}`),
          fromReplay: false,
        };
      }

      const data = JSON.parse(rawText) as {
        model?: string;
        choices?: Array<{ message?: { content?: string } }>;
        usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number; cost?: number };
      };
      const text = data.choices?.[0]?.message?.content ?? '';
      const cost = typeof data.usage?.cost === 'number' ? data.usage.cost : 0.01;
      this.spentUsd += cost;

      return {
        ok: true,
        route: this.route,
        requestedModelId: request.modelId,
        resolvedModelId: data.model ?? request.modelId,
        effort: request.effort,
        text,
        usage: {
          inputTokens: data.usage?.prompt_tokens ?? 0,
          outputTokens: data.usage?.completion_tokens ?? 0,
          cachedInputTokens: 0,
          reasoningTokens: 0,
          totalTokens: data.usage?.total_tokens ?? 0,
          estimatedCostUsd: cost,
        },
        durationMs: Date.now() - started,
        exitCode: 0,
        errorKind: null,
        errorMessage: null,
        fromReplay: false,
      };
    } catch (err) {
      const canceled = request.signal?.aborted ?? false;
      return {
        ok: false,
        route: this.route,
        requestedModelId: request.modelId,
        resolvedModelId: request.modelId,
        effort: request.effort,
        text: '',
        usage: { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, reasoningTokens: 0, totalTokens: 0 },
        durationMs: Date.now() - started,
        exitCode: null,
        errorKind: canceled ? 'canceled' : 'timeout',
        errorMessage: sanitizeDiagnostics(err instanceof Error ? err.message : String(err)),
        fromReplay: false,
      };
    } finally {
      clearTimeout(timer);
      request.signal?.removeEventListener('abort', onAbort);
    }
  }
}
