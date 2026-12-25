import {
  checkPoolEligibility,
  finalizeAdapterCall,
  readQuotaLedger,
  recordAdapterCooldown,
  reserveAdapterCall,
  updateQuotaPoolSnapshot,
  type NightlyBudgetLimits,
} from '../quota.js';
import type { AdapterResult, QuotaPoolStatus, ReachableModel, RouteKind } from '../types.js';
import { AgyCliAdapter, agyPoolForModel } from './agy.js';
import { ClaudeCliAdapter } from './claude.js';
import { CodexCliAdapter } from './codex.js';
import { MockAdapter, ReplayAdapter } from './mock-replay.js';
import { RemoteApiAdapter, type RemoteApiConfig } from './remote.js';
import type { AdapterDoctorReport, InvokeRequest, ModelAdapter } from './types.js';

export interface AdapterRegistryOptions {
  homeDir?: string;
  openrouter?: Partial<RemoteApiConfig>;
  openaiCompat?: Partial<RemoteApiConfig>;
  limitsOverride?: Partial<NightlyBudgetLimits>;
}

export class AdapterRegistry {
  private readonly adapters: Map<RouteKind, ModelAdapter>;
  private readonly homeDir?: string;
  private readonly limitsOverride?: Partial<NightlyBudgetLimits>;
  readonly replay: ReplayAdapter;

  constructor(options: AdapterRegistryOptions = {}) {
    this.homeDir = options.homeDir;
    this.limitsOverride = options.limitsOverride;
    this.replay = new ReplayAdapter(options.homeDir);

    const list: ModelAdapter[] = [
      new ClaudeCliAdapter(),
      new CodexCliAdapter(),
      new AgyCliAdapter(),
      new RemoteApiAdapter('openrouter-api', options.openrouter),
      new RemoteApiAdapter('openai-compat-api', options.openaiCompat),
      new MockAdapter(),
      this.replay,
    ];
    this.adapters = new Map(list.map((a) => [a.route, a]));
  }

  get(route: RouteKind): ModelAdapter | undefined {
    return this.adapters.get(route);
  }

  async doctorAll(): Promise<AdapterDoctorReport[]> {
    const reports: AdapterDoctorReport[] = [];
    // Sequential to avoid spawning multiple CLIs simultaneously on modest hardware
    for (const adapter of this.adapters.values()) {
      reports.push(await adapter.doctor());
    }
    return reports;
  }

  async discoverReachableModels(options: {
    mode: 'live' | 'mock' | 'replay' | 'dry-run';
    only?: string[];
    exclude?: string[];
  }): Promise<{ models: ReachableModel[]; pools: QuotaPoolStatus[] }> {
    const pools: QuotaPoolStatus[] = [];
    let models: ReachableModel[] = [];

    if (options.mode === 'mock') {
      const mock = this.adapters.get('mock')!;
      models = await mock.discoverModels();
      pools.push(...(await mock.checkQuota()));
    } else if (options.mode === 'replay') {
      models = await this.replay.discoverModels();
      pools.push(...(await this.replay.checkQuota()));
    } else {
      // Live or dry-run: inspect local subscription CLIs first, then opt-in remote APIs
      const routes: RouteKind[] = ['claude-cli', 'codex-cli', 'agy-cli', 'openrouter-api', 'openai-compat-api'];
      for (const route of routes) {
        const adapter = this.adapters.get(route);
        if (!adapter) continue;
        const [adapterModels, adapterPools] = await Promise.all([
          adapter.discoverModels(),
          adapter.checkQuota(),
        ]);
        models.push(...adapterModels);
        pools.push(...adapterPools);
      }
      if (pools.length > 0) {
        await updateQuotaPoolSnapshot(pools, { homeDir: this.homeDir });
      }
    }

    const ledger = readQuotaLedger(this.homeDir);
    models = models.map((m) => {
      const poolCheck = checkPoolEligibility(ledger, m.route, m.poolId);
      if (!poolCheck.eligible) {
        return { ...m, available: false, unavailableReason: poolCheck.reason };
      }
      return m;
    });

    if (options.only && options.only.length > 0) {
      const filters = options.only.map((s) => s.toLowerCase());
      models = models.filter((m) =>
        filters.some(
          (f) =>
            m.route.toLowerCase().includes(f) ||
            m.lab.toLowerCase().includes(f) ||
            m.canonicalModelId.toLowerCase().includes(f) ||
            m.routeModelId.toLowerCase().includes(f),
        ),
      );
    }

    if (options.exclude && options.exclude.length > 0) {
      const excl = options.exclude.map((s) => s.toLowerCase());
      models = models.map((m) => {
        const excluded = excl.some(
          (f) =>
            m.route.toLowerCase().includes(f) ||
            m.lab.toLowerCase().includes(f) ||
            m.canonicalModelId.toLowerCase().includes(f) ||
            m.routeModelId.toLowerCase().includes(f),
        );
        return excluded ? { ...m, available: false, unavailableReason: 'Excluded by --exclude filter' } : m;
      });
    }

    return { models, pools };
  }

  async invokeGuarded(request: InvokeRequest, reason = 'stage_execution'): Promise<AdapterResult> {
    const adapter = this.adapters.get(request.route);
    if (!adapter) {
      return {
        ok: false,
        route: request.route,
        requestedModelId: request.modelId,
        resolvedModelId: request.modelId,
        effort: request.effort,
        text: '',
        usage: { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, reasoningTokens: 0, totalTokens: 0 },
        durationMs: 0,
        exitCode: null,
        errorKind: 'unavailable',
        errorMessage: `Unknown adapter route: ${request.route}`,
        fromReplay: false,
      };
    }

    // Hard block live calls in CI / offline mode
    if (
      process.env.CONCLAVE_OFFLINE_ONLY === '1' &&
      request.route !== 'mock' &&
      request.route !== 'replay'
    ) {
      return {
        ok: false,
        route: request.route,
        requestedModelId: request.modelId,
        resolvedModelId: request.modelId,
        effort: request.effort,
        text: '',
        usage: { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, reasoningTokens: 0, totalTokens: 0 },
        durationMs: 0,
        exitCode: null,
        errorKind: 'policy_blocked',
        errorMessage: 'Live model calls are blocked when CONCLAVE_OFFLINE_ONLY=1',
        fromReplay: false,
      };
    }

    const poolId =
      request.route === 'agy-cli'
        ? agyPoolForModel(request.modelId)
        : request.route === 'claude-cli'
          ? 'claude-cli:subscription'
          : request.route === 'codex-cli'
            ? 'codex-cli:subscription'
            : `${request.route}:default`;

    const reservation = await reserveAdapterCall({
      callId: request.callId,
      adapter: request.route,
      poolId,
      modelId: request.modelId,
      reason,
      homeDir: this.homeDir,
      limitsOverride: this.limitsOverride,
    });

    if (!reservation.reserved) {
      return {
        ok: false,
        route: request.route,
        requestedModelId: request.modelId,
        resolvedModelId: request.modelId,
        effort: request.effort,
        text: '',
        usage: { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, reasoningTokens: 0, totalTokens: 0 },
        durationMs: 0,
        exitCode: null,
        errorKind: 'quota_exhausted',
        errorMessage: reservation.reason ?? 'Quota reservation rejected',
        fromReplay: false,
      };
    }

    const result = await adapter.invoke(request);

    if (request.route !== 'mock' && request.route !== 'replay') {
      if (result.errorKind === 'rate_limit' || result.errorKind === 'quota_exhausted') {
        await recordAdapterCooldown(
          request.route,
          poolId,
          result.retryAfterIso ?? null,
          result.errorMessage ?? 'Rate limit observed',
          { homeDir: this.homeDir },
        );
        await finalizeAdapterCall({
          callId: request.callId,
          outcome: 'rate_limited',
          homeDir: this.homeDir,
        });
      } else {
        await finalizeAdapterCall({
          callId: request.callId,
          outcome: result.ok ? 'ok' : 'error',
          homeDir: this.homeDir,
        });
      }
    }

    return result;
  }
}
