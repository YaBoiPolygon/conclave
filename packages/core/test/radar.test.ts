import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildRadarSnapshot,
  computeHistoryGaps,
  deduplicateObservations,
  discoverLiveBenchReleasesFromJs,
  listZipEntries,
  loadLatestRadarSnapshot,
  normalizeObservationScore,
  parseCsvObjects,
  parseLiveBenchCsv,
  parseOpenLmHtml,
  parseOpenRouterCatalogJson,
  parseSweBenchHtml,
  refreshRadar,
  resolveModelIdentity,
  safeRadarFetch,
  scoreModelForVector,
  type Observation,
} from '../src/index.js';

const tempDirs: string[] = [];
function makeTmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'conclave-radar-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Model identity resolution', () => {
  it('separates Claude Opus 5.6 from Claude Opus 5.5 strictly', () => {
    const opus56 = resolveModelIdentity('Claude Opus 5.6');
    const opus55 = resolveModelIdentity('claude-opus-5-5_max');
    expect(opus56.canonicalId).toBe('anthropic/claude-opus-5.6');
    expect(opus55.canonicalId).toBe('anthropic/claude-opus-5.5');
    expect(opus55.effort).toBe('max');
    expect(opus56.canonicalId).not.toBe(opus55.canonicalId);
  });

  it('separates Astra from Sol and preserves release versions', () => {
    const astra63 = resolveModelIdentity('gpt-6.3-astra_high');
    const astra62 = resolveModelIdentity('GPT-6.2 Astra');
    const sol62 = resolveModelIdentity('gpt-6.2-sol_medium');
    expect(astra63.canonicalId).toBe('openai/gpt-6.3-astra');
    expect(astra63.effort).toBe('high');
    expect(astra62.canonicalId).toBe('openai/gpt-6.2-astra');
    expect(sol62.canonicalId).toBe('openai/gpt-6.2-sol');
    expect(sol62.effort).toBe('medium');
    expect(new Set([astra63.canonicalId, astra62.canonicalId, sol62.canonicalId]).size).toBe(3);
  });

  it('separates Gemini 4 Neon effort variants cleanly', () => {
    const low = resolveModelIdentity('gemini-4-neon-low');
    const high = resolveModelIdentity('gemini-4-neon-high');
    const xhigh = resolveModelIdentity('gemini-4-neon_xhigh');
    expect(low.canonicalId).toBe('google/gemini-4-neon');
    expect(low.effort).toBe('low');
    expect(high.effort).toBe('high');
    expect(xhigh.effort).toBe('xhigh');
  });

  it('keeps fuzzy unknown releases unresolved instead of silently merging', () => {
    const unknown = resolveModelIdentity('Claude Opus 5.9 Experimental');
    expect(unknown.canonicalId).toBeNull();
    expect(unknown.exactMatch).toBe(false);
    expect(unknown.suggestedCanonicalId).toBeTruthy();
  });
});

describe('Parsers & security guards', () => {
  it('parses RFC 4180 multiline quoted CSV cells', () => {
    const csv = `Model version,Score,Notes\n"gpt-6-astra_max",1800.28,"Line 1\n""quoted"" line 2"\nclaude-opus-5-5_max,1820.31,clean\n`;
    const rows = parseCsvObjects(csv);
    expect(rows).toHaveLength(2);
    expect(rows[0]!['Model version']).toBe('gpt-6-astra_max');
    expect(rows[0]!['Notes']).toContain('"quoted" line 2');
    expect(rows[1]!['Score']).toBe('1820.31');
  });

  it('rejects non-allowlisted HTTP origins', async () => {
    await expect(
      safeRadarFetch('https://evil.example.com/steal', {
        fetchImpl: async () => new Response('nope', { status: 200 }),
      }),
    ).rejects.toThrow(/Origin not in radar allowlist/);
  });

  it('rejects malformed or zip-slip ZIP buffers', () => {
    // Construct a minimal fake ZIP with a "../escape.csv" filename in central directory
    const name = Buffer.from('../escape.csv', 'utf8');
    const cd = Buffer.alloc(46 + name.length);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(0, 10);
    cd.writeUInt32LE(0, 20);
    cd.writeUInt32LE(0, 24);
    cd.writeUInt16LE(name.length, 28);
    name.copy(cd, 46);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(1, 10);
    eocd.writeUInt32LE(cd.length, 12);
    eocd.writeUInt32LE(0, 16);
    const fakeZip = Buffer.concat([cd, eocd]);
    expect(() => listZipEntries(fakeZip)).toThrow(/path traversal/i);
  });

  it('discovers LiveBench release IDs from static JS without executing code', () => {
    const js = `const RELEASES = ["20251101", "20261106", "20261216"];`;
    expect(discoverLiveBenchReleasesFromJs(js)).toEqual(['20251101', '20261106', '20261216']);
  });

  it('parses LiveBench CSV, SWE-bench HTML, OpenLM HTML, and OpenRouter catalog', () => {
    const now = '2026-12-25T00:00:00.000Z';
    const lbObs = parseLiveBenchCsv(
      'model,long_agentic,coding,design\nclaude-fable-5.2,82.9,79.2,86.5\n',
      '20261216',
      now,
    );
    expect(lbObs).toHaveLength(3);
    expect(lbObs[0]!.canonicalModelId).toBe('anthropic/claude-fable-5.2');
    expect(lbObs[0]!.observedDate).toBe('2026-12-16');

    const sweHtml = `<html><script id="leaderboard-data">[{"name":"Verified","results":[{"model_display":"Claude Opus 5.6","model_org":"Anthropic","reasoning_effort":"high","resolved":82.4,"agent":"mini-swe","date":"2026-12-21"}]}]</script></html>`;
    const swe = parseSweBenchHtml(sweHtml, now);
    expect(swe.observations).toHaveLength(1);
    expect(swe.observations[0]!.harness).toBe('mini-swe');
    expect(swe.observations[0]!.effort).toBe('high');

    const openLmHtml = `<table><tr><th></th><th>Model</th><th>Arena Elo</th><th>Coding</th><th>Vision</th><th>ARC-AGI</th><th>Organization</th></tr><tr><td>🏆</td><td>GPT-6.3 Astra</td><td>1538</td><td>1583</td><td>1334</td><td>95.8</td><td>OpenAI</td></tr></table>`;
    const openLm = parseOpenLmHtml(openLmHtml, now);
    expect(openLm.length).toBeGreaterThanOrEqual(4);
    expect(openLm[0]!.canonicalModelId).toBe('openai/gpt-6.3-astra');

    const orCatalog = parseOpenRouterCatalogJson(
      JSON.stringify({
        data: [
          {
            id: 'openai/gpt-6.3-astra',
            name: 'OpenAI: GPT-6.3 Astra',
            context_length: 256000,
            architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] },
            supported_parameters: ['tools', 'structured_outputs', 'reasoning'],
          },
        ],
      }),
      now,
    );
    expect(orCatalog).toHaveLength(1);
    expect(orCatalog[0]!.supportsTools).toBe(true);
    expect(orCatalog[0]!.provisional).toBe(false);
  });
});

describe('Normalization, deduplication, shrinkage, and refresh resilience', () => {
  const baseObs: Observation = {
    id: 'o1',
    sourceId: 'epoch',
    upstreamBenchmarkId: 'swe-bench-verified',
    benchmarkName: 'SWE-bench Verified',
    harness: 'epoch-hub',
    rawModelLabel: 'claude-opus-5-6_high',
    canonicalModelId: 'anthropic/claude-opus-5.6',
    lab: 'Anthropic',
    effort: 'high',
    capability: 'agentic_coding',
    relevanceWeight: 1,
    rawScore: 0.84,
    unit: 'fraction',
    direction: 'higher_is_better',
    baseline: 0,
    ceiling: 1,
    observedDate: '2026-12-20',
    retrievedAt: '2026-12-25T00:00:00.000Z',
    sourceUrl: 'https://epoch.ai/benchmarks',
  };

  it('deduplicates mirrored upstream benchmarks preferring higher-authority source', () => {
    const dup: Observation = { ...baseObs, id: 'o2', sourceId: 'openlm', rawScore: 0.80 };
    const { kept, deduplicatedCount } = deduplicateObservations([dup, baseObs]);
    expect(kept).toHaveLength(1);
    expect(deduplicatedCount).toBe(1);
    expect(kept[0]!.sourceId).toBe('epoch');
  });

  it('prevents a single sparse observation from beating well-evidenced frontier coverage', () => {
    const sparseSingle: Observation = {
      ...baseObs,
      id: 'sparse1',
      canonicalModelId: 'openai/gpt-ada',
      rawModelLabel: 'GPT-Ada',
      rawScore: 0.92,
      relevanceWeight: 0.4,
    };
    const richA: Observation = { ...baseObs, id: 'r1', upstreamBenchmarkId: 'b1', rawScore: 0.86 };
    const richB: Observation = { ...baseObs, id: 'r2', upstreamBenchmarkId: 'b2', rawScore: 0.87 };
    const richC: Observation = { ...baseObs, id: 'r3', upstreamBenchmarkId: 'b3', rawScore: 0.85 };

    const snap = buildRadarSnapshot({
      snapshotId: 'test-shrink',
      createdAt: '2026-12-25T00:00:00.000Z',
      sources: [],
      observations: [sparseSingle, richA, richB, richC],
      catalog: [],
    });

    const leaders = snap.capabilityLeaders['agentic_coding']!;
    expect(leaders[0]!.canonicalModelId).toBe('anthropic/claude-opus-5.6');
    const sparseCap = snap.models.find((m) => m.canonicalModelId === 'openai/gpt-ada')!.capabilities['agentic_coding']!;
    expect(sparseCap.observedCoverage).toBeLessThan(0.25);
    expect(sparseCap.uncertainty).toBeGreaterThan(10);

    // Unobserved dimension (cad_3d) transparently has 0 observedCoverage
    const cadScore = scoreModelForVector(snap, 'anthropic/claude-opus-5.6', 'high', { cad_3d: 1 });
    expect(cadScore.observedCoverage).toBe(0);
    expect(normalizeObservationScore({ ...baseObs, unit: 'elo', rawScore: 1200 })).toBeCloseTo(50, 1);
  });

  it('handles 429 rate limits, schema drift, offline cache, and concurrent single-flight refresh', async () => {
    const tmp = makeTmpDir();
    let lbFetches = 0;
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('livebench.ai/data/')) {
        lbFetches++;
        return new Response(
          'model,long_agentic,coding,reasoning,design,research\nclaude-opus-5.6,85,84,88,89,87\ngpt-6.3-astra,84,88,91,84,86\n',
          { status: 200, headers: { etag: '"lb-v1"' } },
        );
      }
      if (url === 'https://livebench.ai/') {
        return new Response('<script src="./static/js/main.abc.js"></script>', { status: 200 });
      }
      if (url.includes('main.abc.js')) {
        return new Response('const v = ["20261216"];', { status: 200 });
      }
      if (url.includes('epoch.ai')) {
        return new Response('rate limited', { status: 429, headers: { 'retry-after': '120' } });
      }
      if (url.includes('openrouter.ai')) {
        return new Response(
          JSON.stringify({
            data: Array.from({ length: 12 }, (_, idx) => ({
              id: `openai/model-${idx}`,
              name: `Model ${idx}`,
              context_length: 128000,
              architecture: { input_modalities: ['text'], output_modalities: ['text'] },
              supported_parameters: ['tools'],
            })),
          }),
          { status: 200 },
        );
      }
      if (url.includes('swebench.com')) {
        return new Response('<html>broken schema</html>', { status: 200 });
      }
      if (url.includes('openlm.ai')) {
        return new Response('<table><tr><th>Model</th></tr></table>', { status: 200 });
      }
      return new Response('not found', { status: 404 });
    };

    // Concurrent single-flight refresh: second caller should reuse cache after lock
    const [r1, r2] = await Promise.all([
      refreshRadar({ homeDir: tmp, fetchImpl: mockFetch }),
      refreshRadar({ homeDir: tmp, fetchImpl: mockFetch }),
    ]);
    expect(r1.snapshot.totalObservations).toBe(10);
    expect(r1.snapshot.sources.find((s) => s.sourceId === 'epoch')?.status).toBe('rate_limited');
    expect(r2.fromCache || r1.fromCache).toBe(true);
    expect(lbFetches).toBe(1);

    // Subsequent schema drift (empty CSV) must preserve last-known-good state
    const driftFetch: typeof fetch = async () => new Response('bad-data', { status: 200 });
    const rDrift = await refreshRadar({ homeDir: tmp, force: true, fetchImpl: driftFetch });
    expect(rDrift.snapshot.totalObservations).toBe(10);
    expect(loadLatestRadarSnapshot(tmp)?.totalObservations).toBe(10);

    // Gap detection in history
    const gaps = computeHistoryGaps([
      { snapshotId: 's1', timestamp: '2026-12-20T00:00:00.000Z', synthetic: false, sourcesOk: 3, totalObservations: 100, leaders: {} },
      { snapshotId: 's2', timestamp: '2026-12-23T00:00:00.000Z', synthetic: false, sourcesOk: 3, totalObservations: 100, leaders: {} },
    ]);
    expect(gaps).toHaveLength(1);
    expect(gaps[0]!.gapHours).toBe(72);
  });
});
