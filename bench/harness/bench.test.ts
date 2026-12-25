import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { gradeTaskOutput } from './graders.js';
import { renderMarkdownReport, renderSummarySvg, writeBenchmarkArtifacts } from './report.js';
import {
  aggregateSystemSummaries,
  computePairwiseVsTeam,
  pairedBootstrapMeanDelta,
  wilsonInterval,
  type BenchSuiteManifest,
} from './stats.js';

const tmpDirs: string[] = [];

afterEach(() => {
  for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe('Benchmark statistical calculations and deterministic report generation', () => {
  it('computes accurate Wilson 95% intervals and deterministic paired bootstrap CIs', () => {
    const ci = wilsonInterval(4, 5);
    expect(ci.low).toBeGreaterThan(0.35);
    expect(ci.high).toBeLessThan(0.97);
    expect(wilsonInterval(0, 0)).toEqual({ low: 0, high: 0 });

    const b1 = pairedBootstrapMeanDelta([0.2, 0.0, 0.1, 0.3, 0.0]);
    const b2 = pairedBootstrapMeanDelta([0.2, 0.0, 0.1, 0.3, 0.0]);
    expect(b1).toEqual(b2);
    expect(b1.meanDelta).toBeCloseTo(0.12, 3);
  });

  it('grades pre-registered math, exam, research, writing, and bwrap code tasks objectively offline', async () => {
    const mathOk = await gradeTaskOutput(
      'math-markov-absorbing-v1',
      JSON.stringify({
        expectedStepsFromT1: 2.4,
        expectedStepsFromT2: 2.8,
        expectedStepsFromT3: 2.4,
        probAbsorbAFromT1: 0.7,
        probAbsorbBFromT1: 0.3,
        expectedVisitsToT2FromT1: 0.8,
      }),
    );
    expect(mathOk.passed).toBe(true);
    expect(mathOk.score).toBe(1);

    const examOk = await gradeTaskOutput(
      'exam-systems-concurrency-v1',
      JSON.stringify({
        q1_relation: 'concurrent',
        q2_raft_commit_rule: false,
        q3_2pc_blocking_phase: false,
        q4_aba_mitigation: 'tagged_pointer',
      }),
    );
    expect(examOk.passed).toBe(true);

    const badResearch = await gradeTaskOutput('research-corpus-synthesis-v1', 'Invented claim [DOC-9].');
    expect(badResearch.passed).toBe(false);
    expect(badResearch.score).toBeLessThan(0.5);

    const bugfixOk = await gradeTaskOutput(
      'bugfix-lru-ttl-v1',
      JSON.stringify({
        summary: 'Fixed LRU-TTL cache',
        files: [
          {
            path: 'cache.mjs',
            content: `export class LruTtlCache {
  constructor({ maxSize = 100, defaultTtlMs = 1000, now = () => Date.now() } = {}) {
    if (!Number.isFinite(maxSize) || maxSize <= 0) throw new RangeError('maxSize must be > 0');
    this.maxSize = maxSize;
    this.defaultTtlMs = defaultTtlMs;
    this.now = now;
    this.map = new Map();
  }
  purgeExpired() {
    const t = this.now();
    for (const [k, v] of this.map.entries()) {
      if (t >= v.expiresAt) this.map.delete(k);
    }
  }
  set(key, value, ttlMs = this.defaultTtlMs) {
    if (ttlMs <= 0) { this.map.delete(key); return; }
    const expiresAt = this.now() + ttlMs;
    if (this.map.has(key)) {
      this.map.delete(key);
      this.map.set(key, { value, expiresAt });
      return;
    }
    this.purgeExpired();
    if (this.map.size >= this.maxSize) {
      const oldest = this.map.keys().next().value;
      if (oldest !== undefined) this.map.delete(oldest);
    }
    this.map.set(key, { value, expiresAt });
  }
  get(key) {
    const entry = this.map.get(key);
    if (!entry) return undefined;
    if (this.now() >= entry.expiresAt) {
      this.map.delete(key);
      return undefined;
    }
    this.map.delete(key);
    this.map.set(key, entry);
    return entry.value;
  }
  has(key) {
    const entry = this.map.get(key);
    if (!entry) return false;
    if (this.now() >= entry.expiresAt) {
      this.map.delete(key);
      return false;
    }
    return true;
  }
  size() {
    this.purgeExpired();
    return this.map.size;
  }
}`,
          },
        ],
      }),
    );
    expect(bugfixOk.passed, bugfixOk.summary).toBe(true);
    expect(bugfixOk.score).toBe(1);
  });

  it('regenerates identical Markdown and SVG deterministically from one manifest', () => {
    const results = [
      {
        taskId: 't1',
        title: 'Task 1',
        taskClass: 'debugging',
        systemId: 'b1_strongest',
        provenance: 'mock' as const,
        passed: false,
        score: 0.5,
        callsUsed: 1,
        totalTokens: 1000,
        wallMs: 2000,
        modelsUsed: ['model-a'],
        summary: '3/6',
      },
      {
        taskId: 't1',
        title: 'Task 1',
        taskClass: 'debugging',
        systemId: 'conclave_team',
        provenance: 'mock' as const,
        passed: true,
        score: 1.0,
        callsUsed: 2,
        totalTokens: 2100,
        wallMs: 4200,
        modelsUsed: ['model-a', 'model-b'],
        summary: '6/6',
      },
    ];

    const manifest: BenchSuiteManifest = {
      schemaVersion: '1.0.0',
      suiteId: 'test-suite',
      createdAt: '2026-12-25T00:00:00.000Z',
      gitSha: 'abc1234',
      provenance: 'mock',
      radarSnapshotId: 'radar-test',
      taskHashes: { t1: 'sha256:test' },
      notes: ['Mock verification suite'],
      systems: aggregateSystemSummaries(results, { b1_strongest: 'B1 Strongest', conclave_team: 'Conclave Team' }),
      pairwiseVsTeam: computePairwiseVsTeam(results),
      results,
    };

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'conclave-bench-test-'));
    tmpDirs.push(tmp);
    const out = writeBenchmarkArtifacts(tmp, manifest);
    expect(fs.readFileSync(out.markdownPath, 'utf8')).toBe(renderMarkdownReport(manifest));
    expect(fs.readFileSync(out.svgPath, 'utf8')).toBe(renderSummarySvg(manifest));
    expect(fs.readFileSync(out.svgPath, 'utf8')).toContain('<svg');
  });
});
