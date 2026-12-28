import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { containment, findBrowser, verifyChange, verifyCode, verifyWebApp, type BrowserStep } from '../src/index.js';

const temp: string[] = [];
const tree = (files: Record<string, string>) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'conclave-verify-'));
  temp.push(d);
  for (const [f, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true });
    fs.writeFileSync(path.join(d, f), body);
  }
  return d;
};
afterAll(() => temp.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

const PAGE = (body: string, script = '') => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Hours</title></head><body><main><h1>Hours</h1>${body}</main><script>${script}</script></body></html>`;
const GOOD = PAGE('<label for="h">Hours</label><input id="h"><button id="b">Add</button><p id="o"></p>', "document.getElementById('b').onclick=()=>{document.getElementById('o').textContent='Total '+(+document.getElementById('h').value*10).toFixed(2)}");
const steps: BrowserStep[] = [{ do: 'fill', label: 'Hours', value: '3' }, { do: 'click', name: 'Add' }, { do: 'expect-text', text: 'Total 30.00' }];

const browser = await findBrowser();
describe.skipIf(!browser)('web checks in a real browser', () => {
  it('passes a page that works and fails one that computes wrongly', { timeout: 90_000 }, async () => {
    const good = await verifyWebApp(tree({ 'index.html': GOOD }), tree({}), [{ steps, basis: 'independent' }]);
    expect(good.filter((c) => c.status !== 'passed')).toEqual([]);
    expect(good.map((c) => c.id)).toEqual(expect.arrayContaining(['web-render', 'web-axe', 'web-mobile', 'web-flow-1', 'web-console']));
    const wrong = await verifyWebApp(tree({ 'index.html': GOOD.replace('*10', '*11') }), tree({}), [{ steps, basis: 'independent' }]);
    expect(wrong.find((c) => c.id === 'web-flow-1')).toMatchObject({ status: 'failed' });
  });
  it('catches bad contrast, overflow, console errors and outside hosts', { timeout: 90_000 }, async () => {
    const bad = PAGE('<p style="color:#ccc;background:#fff;width:900px">Hard to read</p><img src="https://cdn.example.com/x.png" alt="x">', "throw new Error('boom')");
    const checks = await verifyWebApp(tree({ 'index.html': bad }), tree({}), [{ steps: [{ do: 'click', name: 'Missing' }], basis: 'independent' }]);
    const status = Object.fromEntries(checks.map((c) => [c.id, c.status]));
    // A guessed label that is not on the page says nothing about the page.
    expect(status).toMatchObject({ 'web-axe': 'failed', 'web-mobile': 'failed', 'web-console': 'failed', 'web-offline': 'failed', 'web-flow-1': 'skipped' });
  });
});

const box = await containment();
// Skipping is fine on a computer without a sandbox. In CI it would hide a broken one.
it.runIf(process.env.CONCLAVE_REQUIRE_SANDBOX)('has a sandbox that passes its own test', () => {
  expect(box, JSON.stringify(box)).toMatchObject({ verified: true });
});
describe.skipIf(!box.verified)(`running generated code inside ${box.kind}`, () => {
  const options = { allowUncontained: false };
  it('proves its own boundary', () => {
    expect(box.checks.every((c) => c.passed)).toBe(true);
  });
  it('runs tests and reports the failure text', { timeout: 60_000 }, async () => {
    const ok = await verifyCode(tree({ 'sum.mjs': 'export const sum=(a,b)=>a+b;', 'test.mjs': "import {sum} from './sum.mjs'; if (sum(1,2)!==3) process.exit(1);" }), options);
    expect(ok.find((c) => c.id === 'tests'), JSON.stringify(ok)).toMatchObject({ status: 'passed', basis: 'author' });
    const bad = await verifyCode(tree({ 'test.mjs': "throw new Error('wrong sum')" }), options);
    expect(bad.find((c) => c.id === 'tests')).toMatchObject({ status: 'failed' });
    expect(bad.find((c) => c.id === 'tests')!.summary).toContain('wrong sum');
  });
  it('accepts a fix only with a test that fails on the old code', { timeout: 60_000 }, async () => {
    const pkg = JSON.stringify({ type: 'module', scripts: { test: 'node --test' } });
    const old = { 'package.json': pkg, 'sum.js': 'export const sum=(a,b)=>a-b;' };
    const test = "import {sum} from './sum.js'; import assert from 'node:assert'; import t from 'node:test'; t('sum',()=>assert.equal(sum(2,2),4));";
    const fixed = { ...old, 'sum.js': 'export const sum=(a,b)=>a+b;', 'sum.test.js': test };
    const good = await verifyChange({ changedDir: tree(fixed), baseDir: tree(old), files: ['sum.js', 'sum.test.js'], isFix: true, options });
    expect(good.map((c) => [c.id, c.status]), JSON.stringify(good)).toEqual([['tests', 'passed'], ['regression', 'passed']]);
    const useless = { ...fixed, 'sum.test.js': test.replace('assert.equal(sum(2,2),4)', 'assert.ok(sum)') };
    const weak = await verifyChange({ changedDir: tree(useless), baseDir: tree(old), files: ['sum.js', 'sum.test.js'], isFix: true, options });
    expect(weak.find((c) => c.id === 'regression')!.status).toBe('failed');
  });
});
