import { sha256Hex } from '../storage.js';
import type {
  AdapterResult,
  AdapterStreamEvent,
  EffortLevel,
  QuotaPoolStatus,
  ReachableModel,
  RouteKind,
} from '../types.js';

export interface InvokeRequest {
  callId: string;
  route: RouteKind;
  modelId: string;
  effort: EffortLevel;
  prompt: string;
  systemPrompt?: string;
  promptTemplateVersion: string;
  jsonSchema?: Record<string, unknown>;
  timeoutMs?: number;
  cwd?: string;
  signal?: AbortSignal;
  onEvent?: (event: AdapterStreamEvent) => void;
  // Used by mock adapter for deterministic fault injection or task routing
  stageRole?: string;
  taskClass?: string;
  mockFault?: 'none' | 'partial_stream' | 'malformed_output' | 'timeout' | 'quota_429' | 'crash';
}

export interface AdapterDoctorReport {
  route: RouteKind;
  name: string;
  status: 'discovered' | 'smoke_verified' | 'blocked' | 'unavailable' | 'disabled';
  binaryPath: string | null;
  version: string | null;
  modelsDiscovered: number;
  pools: QuotaPoolStatus[];
  detail: string;
}

export interface ModelAdapter {
  readonly route: RouteKind;
  readonly name: string;
  readonly localSubscription: boolean;
  discoverModels(): Promise<ReachableModel[]>;
  checkQuota(): Promise<QuotaPoolStatus[]>;
  doctor(): Promise<AdapterDoctorReport>;
  invoke(request: InvokeRequest): Promise<AdapterResult>;
}

export function computeRequestFingerprint(req: Pick<InvokeRequest, 'route' | 'modelId' | 'effort' | 'promptTemplateVersion' | 'prompt' | 'systemPrompt' | 'jsonSchema'>): string {
  return sha256Hex(
    JSON.stringify({
      route: req.route,
      modelId: req.modelId,
      effort: req.effort,
      promptTemplateVersion: req.promptTemplateVersion,
      systemPrompt: req.systemPrompt ?? '',
      prompt: req.prompt,
      jsonSchema: req.jsonSchema ?? null,
    }),
  );
}
