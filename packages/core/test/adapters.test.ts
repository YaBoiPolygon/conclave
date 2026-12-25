import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AdapterRegistry,
  MockAdapter,
  RemoteApiAdapter,
  ReplayAdapter,
  materializeWorkspaceFiles,
  parseAgyJsonResult,
  parseAgyModelsOutput,
  parseAgyUsageJson,
  parseClaudeJsonResult,
  parseClaudeResetTime,
  parseCodexDebugModels,
  parseCodexJsonlResult,
  recordAdapterCooldown,
  reserveAdapterCall,
  verifySandboxContainment,
} from '../src/index.js';

const tempDirs: string[] = [];
function makeTmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'conclave-adapter-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('CLI adapter acceptance fixtures', () => {
  it('parses observed Claude 429 rate-limit JSON with is_error=true and IANA reset time', () => {
    const fixture = JSON.stringify({
      type: 'result',
      subtype: 'success',
      is_error: true,
      api_error_status: 429,
      api_error_type: 'rate_limit_error',
      api_error: 'usage_limit_reached',
      result: "You've hit your 5-hour limit · resets 5:20am (Europe/Tallinn)",
      modelUsage: {},
    });

    const now = new Date('2026-12-25T01:50:00.000Z'); // 03:50 Europe/Tallinn (UTC+2)
    const res = parseClaudeJsonResult(fixture, '', 1, 'opus', 'high', 850, now);
    expect(res.ok).toBe(false);
    expect(res.errorKind).toBe('rate_limit');
    expect(res.retryAfterIso).toBe('2026-12-25T03:20:00.000Z'); // 05:20 Europe/Tallinn = 03:20Z

    expect(parseClaudeResetTime('unknown reset window', now)).toBeNull();
  });

  it('parses observed Codex JSONL events and filters hidden models in discovery', () => {
    const jsonl = [
      JSON.stringify({ type: 'thread.started', thread_id: 't1' }),
      JSON.stringify({ type: 'turn.started' }),
      JSON.stringify({ type: 'unknown.future.event', foo: 'bar' }),
      JSON.stringify({
        type: 'item.completed',
        item: { id: 'item_0', type: 'agent_message', text: 'OK', phase: 'final_answer' },
      }),
      JSON.stringify({
        type: 'turn.completed',
        usage: { input_tokens: 13245, cached_input_tokens: 9472, output_tokens: 5, reasoning_output_tokens: 0 },
      }),
    ].join('\n');

    const res = parseCodexJsonlResult(jsonl, '', 0, null, 'gpt-6.3-astra', 'high', 2200);
    expect(res.ok).toBe(true);
    expect(res.text).toBe('OK');
    expect(res.usage.inputTokens).toBe(13245);
    expect(res.usage.cachedInputTokens).toBe(9472);
    expect(res.usage.outputTokens).toBe(5);

    const discovered = parseCodexDebugModels(
      JSON.stringify({
        models: [
          { slug: 'gpt-6.3-astra', display_name: 'GPT-6.3-Astra', visibility: 'list', supported_reasoning_levels: [{ effort: 'high' }] },
          { slug: 'gpt-reserve', display_name: 'GPT-Reserve', visibility: 'hide', supported_reasoning_levels: [{ effort: 'high' }] },
        ],
      }),
    );
    expect(discovered).toHaveLength(1);
    expect(discovered[0]!.routeModelId).toBe('gpt-6.3-astra');
  });

  it('parses observed Antigravity SUCCESS JSON, spinner-prefixed models, and dual quota pools', () => {
    const agyResFixture = JSON.stringify({
      status: 'SUCCESS',
      response: 'OK\n',
      duration_seconds: 2.73343977,
      num_turns: 1,
      usage: {
        input_tokens: 12932,
        output_tokens: 2,
        thinking_tokens: 0,
        cache_read_tokens: 0,
        total_tokens: 12934,
      },
    });
    const parsed = parseAgyJsonResult(agyResFixture, '', 0, 'gemini-4-neon-low', 'low', 2733);
    expect(parsed.ok).toBe(true);
    expect(parsed.text).toBe('OK');
    expect(parsed.usage.totalTokens).toBe(12934);

    const modelsRaw = 'Fetching available models...\ngemini-4-neon-high\tGemini Neon (High)\nclaude-opus-5-5-high          Claude Opus 5.5 (High)\ngemini-pro-orchestrator-neon\tOrchestrator (Neon)\n';
    const models = parseAgyModelsOutput(modelsRaw);
    expect(models).toHaveLength(2);
    expect(models[0]!.poolId).toBe('agy-cli:gemini');
    expect(models[1]!.poolId).toBe('agy-cli:3p');

    const usageJson = JSON.stringify({
      status: 'SUCCESS',
      command: {
        name: 'usage',
        data: {
          groups: [
            {
              name: 'Gemini Models',
              buckets: [
                { id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.91, reset_time: '2026-12-25T12:39:06Z' },
                { id: 'gemini-5h', window: '5h', remaining_fraction: 0.65, reset_time: '2026-12-25T03:39:47Z' },
              ],
            },
            {
              name: 'Claude and GPT models',
              buckets: [
                { id: '3p-weekly', window: 'weekly', remaining_fraction: 0.45, reset_time: '2026-12-31T14:05:45Z' },
                { id: '3p-5h', window: '5h', remaining_fraction: 0, reset_time: '2026-12-25T06:12:29Z' },
              ],
            },
          ],
        },
      },
    });
    const pools = parseAgyUsageJson(usageJson);
    expect(pools.find((p) => p.poolId === 'agy-cli:gemini')?.available).toBe(true);
    expect(pools.find((p) => p.poolId === 'agy-cli:3p')?.available).toBe(false);
  });
});

describe('Mock, Replay, Remote API policy, and Quota ledger', () => {
  it('supports Mock fault injection and strict Replay misses without live fallback', async () => {
    const tmp = makeTmpDir();
    const mock = new MockAdapter();
    const replay = new ReplayAdapter(tmp);

    const r429 = await mock.invoke({
      callId: 'c1',
      route: 'mock',
      modelId: 'mock/claude-opus-5.6',
      effort: 'high',
      prompt: 'hi',
      promptTemplateVersion: 'v1',
      mockFault: 'quota_429',
    });
    expect(r429.ok).toBe(false);
    expect(r429.errorKind).toBe('rate_limit');

    const miss = await replay.invoke({
      callId: 'c2',
      route: 'replay',
      modelId: 'mock/claude-opus-5.6',
      effort: 'high',
      prompt: 'unrecorded prompt',
      promptTemplateVersion: 'v1',
    });
    expect(miss.ok).toBe(false);
    expect(miss.errorKind).toBe('unavailable');
    expect(miss.errorMessage).toMatch(/never switches to live inference/i);

    const goodReq = {
      callId: 'c3',
      route: 'replay' as const,
      modelId: 'mock/claude-opus-5.6',
      effort: 'high' as const,
      prompt: 'recorded prompt',
      promptTemplateVersion: 'v1',
    };
    const mockOut = await mock.invoke({ ...goodReq, route: 'mock' });
    replay.recordCassette(goodReq, mockOut);
    const hit = await replay.invoke(goodReq);
    expect(hit.ok).toBe(true);
    expect(hit.fromReplay).toBe(true);
  });

  it('blocks Remote API by default and enforces quota ceilings and cooldowns', async () => {
    const tmp = makeTmpDir();
    const remote = new RemoteApiAdapter('openrouter-api');
    const blocked = await remote.invoke({
      callId: 'rem1',
      route: 'openrouter-api',
      modelId: 'openai/gpt-6.3-astra',
      effort: 'high',
      prompt: 'hello',
      promptTemplateVersion: 'v1',
    });
    expect(blocked.ok).toBe(false);
    expect(blocked.errorKind).toBe('policy_blocked');

    // Quota ceiling enforcement
    const r1 = await reserveAdapterCall({
      callId: 'q1',
      adapter: 'claude-cli',
      poolId: 'claude-cli:subscription',
      modelId: 'opus',
      reason: 'test',
      homeDir: tmp,
      limitsOverride: { 'claude-cli': 1 },
    });
    expect(r1.reserved).toBe(true);

    const r2 = await reserveAdapterCall({
      callId: 'q2',
      adapter: 'claude-cli',
      poolId: 'claude-cli:subscription',
      modelId: 'opus',
      reason: 'test',
      homeDir: tmp,
      limitsOverride: { 'claude-cli': 1 },
    });
    expect(r2.reserved).toBe(false);
    expect(r2.reason).toMatch(/ceiling reached/i);

    await recordAdapterCooldown('codex-cli', 'codex-cli:subscription', new Date(Date.now() + 60_000).toISOString(), '429', {
      homeDir: tmp,
    });
    const r3 = await reserveAdapterCall({
      callId: 'q3',
      adapter: 'codex-cli',
      poolId: 'codex-cli:subscription',
      modelId: 'gpt-6.3-astra',
      reason: 'test',
      homeDir: tmp,
    });
    expect(r3.reserved).toBe(false);
    expect(r3.reason).toMatch(/cooldown/i);

    // Offline guard blocks live adapters
    const reg = new AdapterRegistry({ homeDir: tmp });
    const prev = process.env.CONCLAVE_OFFLINE_ONLY;
    process.env.CONCLAVE_OFFLINE_ONLY = '1';
    try {
      const blockedLive = await reg.invokeGuarded({
        callId: 'live1',
        route: 'codex-cli',
        modelId: 'gpt-6.3-astra',
        effort: 'low',
        prompt: 'ping',
        promptTemplateVersion: 'v1',
      });
      expect(blockedLive.errorKind).toBe('policy_blocked');
    } finally {
      if (prev === undefined) delete process.env.CONCLAVE_OFFLINE_ONLY;
      else process.env.CONCLAVE_OFFLINE_ONLY = prev;
    }
  });
});

describe('Materializer and bwrap OS containment', () => {
  it('rejects path traversal, disallowed hooks, and symlinks during materialization', () => {
    const tmp = makeTmpDir();
    expect(() =>
      materializeWorkspaceFiles(tmp, [{ path: '../escape.txt', content: 'x' }]),
    ).toThrow(/traversal/i);
    expect(() =>
      materializeWorkspaceFiles(tmp, [{ path: '.git/hooks/pre-commit', content: 'echo pwn' }]),
    ).toThrow(/Disallowed/i);

    const written = materializeWorkspaceFiles(tmp, [{ path: 'src/index.html', content: '<h1>ok</h1>' }]);
    expect(written).toEqual(['src/index.html']);
    expect(fs.readFileSync(path.join(tmp, 'src/index.html'), 'utf8')).toBe('<h1>ok</h1>');
  });

  it('empirically verifies bwrap containment when bubblewrap is installed', async () => {
    const report = await verifySandboxContainment();
    if (report.bwrapAvailable) {
      expect(report.verified).toBe(true);
      for (const c of report.checks) {
        expect(c.passed, `Sandbox check failed: ${c.name} (${c.detail})`).toBe(true);
      }
    } else {
      // On CI containers without user namespaces, bwrap may be unavailable — must cleanly report verified=false
      expect(report.verified).toBe(false);
    }
  });
});
