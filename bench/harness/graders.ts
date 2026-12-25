import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  materializeWorkspaceFiles,
  runInSandbox,
  verifyWebAppWorkspace,
} from '../../packages/core/dist/index.js';

export interface GradeResult {
  passed: boolean;
  score: number; // [0, 1]
  summary: string;
  artifacts?: string[];
}

function tryExtractJson(text: string): Record<string, unknown> | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  try {
    const p = JSON.parse(trimmed);
    if (p && typeof p === 'object' && !Array.isArray(p)) return p as Record<string, unknown>;
  } catch {
    // continue
  }
  const fences = [...trimmed.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)];
  for (let i = fences.length - 1; i >= 0; i--) {
    try {
      const p = JSON.parse(fences[i]![1]!.trim());
      if (p && typeof p === 'object' && !Array.isArray(p)) return p as Record<string, unknown>;
    } catch {
      // continue
    }
  }
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try {
      const p = JSON.parse(trimmed.slice(start, end + 1));
      if (p && typeof p === 'object' && !Array.isArray(p)) return p as Record<string, unknown>;
    } catch {
      return null;
    }
  }
  return null;
}

function extractFilesFromResponse(text: string, fallbackPath?: string): Array<{ path: string; content: string }> {
  const parsed = tryExtractJson(text);
  if (parsed && Array.isArray(parsed.files)) {
    const valid: Array<{ path: string; content: string }> = [];
    for (const item of parsed.files) {
      if (
        item &&
        typeof item === 'object' &&
        typeof (item as { path?: unknown }).path === 'string' &&
        typeof (item as { content?: unknown }).content === 'string'
      ) {
        valid.push({
          path: (item as { path: string }).path,
          content: (item as { content: string }).content,
        });
      }
    }
    if (valid.length > 0) return valid;
  }
  if (fallbackPath) {
    const jsFence = text.match(/```(?:js|javascript|mjs|ts)?\s*([\s\S]*?)```/i);
    if (jsFence?.[1]) {
      return [{ path: fallbackPath, content: jsFence[1].trim() }];
    }
  }
  return [];
}

const HIDDEN_ALGO_TEST = `
import assert from 'node:assert/strict';
import { scheduleIntervals } from './solution.mjs';

let passed = 0;
let total = 0;
function check(name, fn) {
  total++;
  try {
    fn();
    passed++;
  } catch (err) {
    console.error('FAIL ' + name + ': ' + (err?.message ?? err));
  }
}

check('basic_weighted', () => {
  const res = scheduleIntervals([
    { id: 'a', start: 0, end: 3, weight: 5 },
    { id: 'b', start: 1, end: 4, weight: 6 },
    { id: 'c', start: 3, end: 5, weight: 4 },
  ]);
  assert.equal(res.totalWeight, 9);
  assert.deepEqual(res.selectedIds, ['a', 'c']);
});

check('invalid_filtered', () => {
  const res = scheduleIntervals([
    { id: 'bad1', start: 5, end: 2, weight: 100 },
    { id: 'bad2', start: 0, end: 1, weight: 0 },
    { id: 'bad3', start: 0, end: 1, weight: -5 },
    { id: 'bad4', start: NaN, end: 1, weight: 50 },
    { id: 'ok', start: 1, end: 2, weight: 7 },
  ]);
  assert.equal(res.totalWeight, 7);
  assert.deepEqual(res.selectedIds, ['ok']);
});

check('zero_length_compatible', () => {
  const res = scheduleIntervals([
    { id: 'z1', start: 2, end: 2, weight: 3 },
    { id: 'z2', start: 2, end: 2, weight: 4 },
    { id: 'left', start: 0, end: 2, weight: 5 },
    { id: 'right', start: 2, end: 5, weight: 6 },
  ]);
  assert.equal(res.totalWeight, 18);
  assert.deepEqual(res.selectedIds, ['left', 'right', 'z1', 'z2']);
});

check('tie_break_fewer_intervals', () => {
  const res = scheduleIntervals([
    { id: 'a', start: 0, end: 2, weight: 5 },
    { id: 'b', start: 2, end: 4, weight: 5 },
    { id: 'single', start: 0, end: 4, weight: 10 },
  ]);
  assert.equal(res.totalWeight, 10);
  assert.deepEqual(res.selectedIds, ['single']);
});

check('tie_break_lexicographic', () => {
  const res = scheduleIntervals([
    { id: 'z', start: 0, end: 5, weight: 10 },
    { id: 'b', start: 0, end: 5, weight: 10 },
    { id: 'a', start: 0, end: 5, weight: 10 },
  ]);
  assert.equal(res.totalWeight, 10);
  assert.deepEqual(res.selectedIds, ['a']);
});

check('perf_20k_intervals', () => {
  const big = [];
  for (let i = 0; i < 20000; i++) {
    big.push({ id: 'i' + String(i).padStart(5, '0'), start: i * 2, end: i * 2 + 3, weight: (i % 7) + 1 });
  }
  const t0 = performance.now();
  const res = scheduleIntervals(big);
  const elapsed = performance.now() - t0;
  assert.ok(elapsed < 1000, 'Too slow: ' + elapsed.toFixed(1) + 'ms');
  assert.ok(res.totalWeight > 30000, 'Unexpected low weight: ' + res.totalWeight);
});

console.log(JSON.stringify({ passed, total }));
`;

const HIDDEN_BUGFIX_TEST = `
import assert from 'node:assert/strict';
import { LruTtlCache } from './cache.mjs';

let passed = 0;
let total = 0;
function check(name, fn) {
  total++;
  try {
    fn();
    passed++;
  } catch (err) {
    console.error('FAIL ' + name + ': ' + (err?.message ?? err));
  }
}

check('rejects_nonpositive_maxsize', () => {
  assert.throws(() => new LruTtlCache({ maxSize: 0 }), RangeError);
  assert.throws(() => new LruTtlCache({ maxSize: -2 }), RangeError);
});

check('update_existing_does_not_evict_live', () => {
  let t = 0;
  const c = new LruTtlCache({ maxSize: 2, defaultTtlMs: 100, now: () => t });
  c.set('a', 1);
  c.set('b', 2);
  c.set('a', 10); // update existing at full capacity, moves 'a' to MRU
  assert.equal(c.size(), 2);
  assert.equal(c.get('b'), 2);
  assert.equal(c.get('a'), 10);
});

check('get_refreshes_lru_order', () => {
  let t = 0;
  const c = new LruTtlCache({ maxSize: 2, defaultTtlMs: 100, now: () => t });
  c.set('a', 1);
  c.set('b', 2);
  assert.equal(c.get('a'), 1); // 'a' becomes MRU; 'b' is LRU
  c.set('c', 3); // should evict 'b', not 'a'
  assert.equal(c.has('b'), false);
  assert.equal(c.get('a'), 1);
  assert.equal(c.get('c'), 3);
});

check('expired_purged_before_eviction', () => {
  let t = 0;
  const c = new LruTtlCache({ maxSize: 2, defaultTtlMs: 100, now: () => t });
  c.set('short', 1, 10);
  c.set('long', 2, 100);
  t = 10; // exact boundary expires 'short'
  assert.equal(c.has('short'), false);
  assert.equal(c.size(), 1);
  c.set('fresh', 3, 100); // should purge expired 'short', NOT evict 'long'
  assert.equal(c.get('long'), 2);
  assert.equal(c.get('fresh'), 3);
  assert.equal(c.size(), 2);
});

check('nonpositive_ttl_deletes_and_expires', () => {
  let t = 50;
  const c = new LruTtlCache({ maxSize: 2, defaultTtlMs: 100, now: () => t });
  c.set('x', 1, 100);
  c.set('x', 2, 0);
  assert.equal(c.has('x'), false);
  assert.equal(c.get('x'), undefined);
  assert.equal(c.size(), 0);
});

check('get_deletes_expired_entry', () => {
  let t = 0;
  const c = new LruTtlCache({ maxSize: 2, defaultTtlMs: 10, now: () => t });
  c.set('k', 42);
  t = 10;
  assert.equal(c.get('k'), undefined);
  assert.equal(c.size(), 0);
});

console.log(JSON.stringify({ passed, total }));
`;

async function runHiddenNodeTest(
  files: Array<{ path: string; content: string }>,
  expectedFile: string,
  testSource: string,
): Promise<GradeResult> {
  if (!files.some((f) => f.path === expectedFile)) {
    return { passed: false, score: 0, summary: `Missing required file ${expectedFile}` };
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'conclave-grade-'));
  try {
    materializeWorkspaceFiles(tmp, files);
    fs.writeFileSync(path.join(tmp, '__hidden_test.mjs'), testSource, 'utf8');
    const res = await runInSandbox({
      workspaceDir: tmp,
      command: process.execPath,
      args: ['__hidden_test.mjs'],
      timeoutMs: 10_000,
      allowNetwork: false,
    });
    const lastLine = res.stdout
      .trim()
      .split(/\r?\n/)
      .reverse()
      .find((l) => l.trim().startsWith('{'));
    if (!lastLine) {
      return {
        passed: false,
        score: 0,
        summary: `Test runner failed (exit=${res.exitCode}): ${(res.stderr || res.stdout).slice(0, 160)}`,
      };
    }
    const parsed = JSON.parse(lastLine) as { passed: number; total: number };
    const score = parsed.total > 0 ? parsed.passed / parsed.total : 0;
    return {
      passed: parsed.passed === parsed.total && parsed.total > 0,
      score: Number(score.toFixed(4)),
      summary: `Hidden bwrap tests: ${parsed.passed}/${parsed.total} passed${res.stderr.trim() ? ` (${res.stderr.trim().split('\n')[0]})` : ''}`,
    };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

export async function gradeTaskOutput(
  taskId: string,
  rawOutput: string,
  options: { workspaceDir?: string; artifactsDir?: string; skipBrowser?: boolean } = {},
): Promise<GradeResult> {
  if (taskId === 'algo-interval-scheduler-v1') {
    const files =
      options.workspaceDir && fs.existsSync(path.join(options.workspaceDir, 'solution.mjs'))
        ? [{ path: 'solution.mjs', content: fs.readFileSync(path.join(options.workspaceDir, 'solution.mjs'), 'utf8') }]
        : extractFilesFromResponse(rawOutput, 'solution.mjs');
    return runHiddenNodeTest(files, 'solution.mjs', HIDDEN_ALGO_TEST);
  }

  if (taskId === 'bugfix-lru-ttl-v1') {
    const files =
      options.workspaceDir && fs.existsSync(path.join(options.workspaceDir, 'cache.mjs'))
        ? [{ path: 'cache.mjs', content: fs.readFileSync(path.join(options.workspaceDir, 'cache.mjs'), 'utf8') }]
        : extractFilesFromResponse(rawOutput, 'cache.mjs');
    return runHiddenNodeTest(files, 'cache.mjs', HIDDEN_BUGFIX_TEST);
  }

  if (taskId === 'math-markov-absorbing-v1') {
    const expected: Record<string, number> = {
      expectedStepsFromT1: 2.4,
      expectedStepsFromT2: 2.8,
      expectedStepsFromT3: 2.4,
      probAbsorbAFromT1: 0.7,
      probAbsorbBFromT1: 0.3,
      expectedVisitsToT2FromT1: 0.8,
    };
    const parsed = tryExtractJson(rawOutput);
    if (!parsed) {
      return { passed: false, score: 0, summary: 'Could not extract structured JSON math answers' };
    }
    let correct = 0;
    const misses: string[] = [];
    for (const [k, exp] of Object.entries(expected)) {
      const got = Number(parsed[k]);
      if (Number.isFinite(got) && Math.abs(got - exp) <= 1e-4) {
        correct++;
      } else {
        misses.push(`${k}: got ${String(parsed[k])}, expected ${exp}`);
      }
    }
    const score = correct / Object.keys(expected).length;
    return {
      passed: correct === Object.keys(expected).length,
      score: Number(score.toFixed(4)),
      summary:
        misses.length === 0
          ? 'Exact recomputation verified: 6/6 Markov quantities match within 1e-4'
          : `${correct}/6 matched; misses: ${misses.slice(0, 3).join('; ')}`,
    };
  }

  if (taskId === 'exam-systems-concurrency-v1') {
    const parsed = tryExtractJson(rawOutput);
    if (!parsed) {
      return { passed: false, score: 0, summary: 'Could not extract structured JSON exam answers' };
    }
    const checks: Array<[string, boolean]> = [
      ['q1_relation', String(parsed.q1_relation).toLowerCase() === 'concurrent'],
      ['q2_raft_commit_rule', parsed.q2_raft_commit_rule === false],
      ['q3_2pc_blocking_phase', parsed.q3_2pc_blocking_phase === false],
      ['q4_aba_mitigation', String(parsed.q4_aba_mitigation).toLowerCase() === 'tagged_pointer'],
    ];
    const correct = checks.filter(([, ok]) => ok).length;
    const wrong = checks.filter(([, ok]) => !ok).map(([k]) => k);
    return {
      passed: correct === checks.length,
      score: Number((correct / checks.length).toFixed(4)),
      summary:
        wrong.length === 0
          ? '4/4 distributed-systems invariants answered accurately'
          : `${correct}/4 correct; missed: ${wrong.join(', ')}`,
    };
  }

  if (taskId === 'research-corpus-synthesis-v1') {
    const text = rawOutput;
    const cites = [...text.matchAll(/\[DOC-(\d+)\]/g)].map((m) => Number(m[1]));
    const uniqueValid = new Set(cites.filter((n) => n >= 1 && n <= 4));
    const fabricated = cites.filter((n) => n < 1 || n > 4);
    const words = text.trim().split(/\s+/).filter(Boolean).length;

    const rubric: Array<[string, boolean]> = [
      ['all_4_docs_cited', uniqueValid.size === 4],
      ['zero_fabricated_cites', fabricated.length === 0],
      ['baseline_metrics', /14,?200/.test(text) && /48\s*ms/i.test(text)],
      ['failover_metrics', /312\s*ms/i.test(text) && /1\.85%/.test(text)],
      ['contradiction_redis_vs_pg', /41%/.test(text) && /pgbouncer/i.test(text) && /(pool|max_connections|200)/i.test(text)],
      ['post_fix_metrics', /74\s*ms/i.test(text) && /0\.08%/.test(text)],
      ['concise_length', words >= 80 && words <= 420],
    ];
    const hit = rubric.filter(([, ok]) => ok).length;
    const missed = rubric.filter(([, ok]) => !ok).map(([k]) => k);
    return {
      passed: hit === rubric.length,
      score: Number((hit / rubric.length).toFixed(4)),
      summary:
        missed.length === 0
          ? `7/7 grounding, citation, and contradiction checks passed (${words} words)`
          : `${hit}/7 checks passed; missed: ${missed.join(', ')} (${words} words)`,
    };
  }

  if (taskId === 'writing-rfc-migration-v1') {
    const text = rawOutput;
    const words = text.trim().split(/\s+/).filter(Boolean).length;
    const rubric: Array<[string, boolean]> = [
      ['sec_context', /##\s*Context\s*&\s*Constraints/i.test(text)],
      ['sec_expand_contract', /##\s*Expand-Contract\s*Phases/i.test(text)],
      ['sec_backfill', /##\s*Backfill\s*&\s*Idempotency/i.test(text)],
      ['sec_cutover', /##\s*Cutover\s*&\s*Rollback/i.test(text)],
      ['sec_verify', /##\s*Verification\s*Plan/i.test(text)],
      ['constraints_mentioned', /120\s*M/i.test(text) && /50\s*ms/i.test(text)],
      ['operational_sql_safety', /lock_timeout/i.test(text) && /(dual[- ]write|trigger)/i.test(text)],
      ['target_length', words >= 220 && words <= 850],
    ];
    const hit = rubric.filter(([, ok]) => ok).length;
    const missed = rubric.filter(([, ok]) => !ok).map(([k]) => k);
    return {
      passed: hit === rubric.length,
      score: Number((hit / rubric.length).toFixed(4)),
      summary:
        missed.length === 0
          ? `8/8 RFC structure & operational safety checks passed (${words} words)`
          : `${hit}/8 checks passed; missed: ${missed.join(', ')} (${words} words)`,
    };
  }

  if (taskId === 'web-ecommerce-storefront-v1') {
    let wsDir = options.workspaceDir;
    let cleanup = false;
    if (!wsDir || !fs.existsSync(path.join(wsDir, 'index.html'))) {
      const files = extractFilesFromResponse(rawOutput);
      if (files.length === 0) {
        return { passed: false, score: 0, summary: 'No web app file bundle found in model output' };
      }
      wsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'conclave-webgrade-'));
      cleanup = true;
      materializeWorkspaceFiles(wsDir, files);
    }
    const artDir = options.artifactsDir ?? path.join(wsDir, '_artifacts');
    try {
      const checks = await verifyWebAppWorkspace(wsDir, artDir, { skipBrowser: options.skipBrowser });
      const passedCount = checks.filter((c) => c.passed).length;
      const total = Math.max(1, checks.length);
      const allPassed = checks.length > 0 && checks.every((c) => c.passed);
      const failedDesc = checks
        .filter((c) => !c.passed)
        .map((c) => `${c.id}: ${c.summary}`)
        .join('; ');
      return {
        passed: allPassed,
        score: Number((passedCount / total).toFixed(4)),
        summary: allPassed
          ? `Playwright + axe-core verified: ${passedCount}/${total} checks passed`
          : `${passedCount}/${total} checks passed (${failedDesc})`,
        artifacts: checks.flatMap((c) => c.artifacts),
      };
    } finally {
      if (cleanup) fs.rmSync(wsDir, { recursive: true, force: true });
    }
  }

  return { passed: false, score: 0, summary: `Unknown taskId: ${taskId}` };
}
