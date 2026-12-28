import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import {
  analyzeRequest,
  verifyCode,
  writeInside,
  readInside,
  isOtherModel,
  CriticResultSchema,
  applyPatch,
  buildSyntheticTestRadarSnapshot,
  captureArtifact,
  captureBase,
  classifyFailure,
  withLastMessage,
  closeWorkspace,
  compareAnswers,
  emptyUsage,
  fetchPublicPage,
  matchMeasuredAccounts,
  modelStages,
  buildPlan,
  normalizeCapabilities,
  openWorkspace,
  parseResetTime,
  plainText,
  pickEffort,
  poolUsage,
  QUALITY_FLOOR,
  readMeasuredUsage,
  recordLimitHit,
  recordSpend,
  renderCard,
  routeCouncil,
  verifyCitations,
  verifyFindings,
  type Account,
  type PoolUsage,
  type RouteInput,
} from '../src/index.js';
import { capabilities, MODELS, provider, USERS } from './fake-host.js';

const now = new Date('2026-12-28T12:00:00Z');
const temp: string[] = [];
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'conclave-unit-'));
  temp.push(d);
  return d;
};
afterAll(() => temp.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

describe('reading T3 capabilities', () => {
  it('finds the effort option by its values and pins the rest to defaults', () => {
    const { catalog } = normalizeCapabilities(USERS.threeLabs, now);
    const astra = catalog.accounts.find((a) => a.id === 'codex_1')!.models[0]!;
    expect(astra.effort?.optionId).toBe('reasoningEffort');
    expect(astra.pinnedOptions).toEqual({ fastMode: false });
    expect(pickEffort(astra, 'max')).toBe('xhigh');
  });
  it('takes unknown drivers and models, marked provisional', () => {
    const { catalog } = normalizeCapabilities(USERS.unknownDriver, now);
    expect(catalog.accounts[0]).toMatchObject({ usable: true, driver: 'hyperdrive' });
    expect(catalog.accounts[0]!.models[0]).toMatchObject({ provisional: true, lab: 'Unknown' });
  });
  it('tells accounts with one nickname apart, and rejects other JSON', () => {
    const caps = capabilities([provider('a', 'codex', 'Same', [MODELS.sol]), provider('b', 'codex', 'Same', [MODELS.sol])]);
    expect(normalizeCapabilities(caps).catalog.accounts.map((a) => a.nickname)).toEqual(['Same', 'Same (2)']);
    expect(() => normalizeCapabilities({ hello: 1 })).toThrow(/providers/);
  });
  it('gives partner models of one account their own pool', () => {
    const a = normalizeCapabilities(USERS.threeLabs, now).catalog.accounts.find((x) => x.id === 'agy_one')!;
    expect(new Set(a.models.map((m) => m.poolKey)).size).toBe(2);
  });
});

describe('failure messages', () => {
  const cases: Array<[string, string, string | undefined]> = [
    ["You've hit your session limit · resets 5:20pm (Europe/Berlin)", 'quota_exhausted', '2026-12-28T16:20:00.000Z'],
    ['You’ve hit your usage limit. Try again at Dec 30th, 2026 3:37 PM.', 'quota_exhausted', undefined],
    ['Weekly limit reached', 'quota_exhausted', undefined],
    ['{"type":"usageLimitExceeded"}', 'quota_exhausted', undefined],
    ['API Error: 529 Overloaded', 'overloaded', undefined],
    ['429 Too Many Requests, retry after 30 seconds', 'rate_limited', '2026-12-28T12:00:30.000Z'],
    ['Not logged in · Please run /login', 'auth', undefined],
    ['Something odd happened', 'unknown', undefined],
  ];
  for (const [text, kind, reset] of cases) {
    it(`${kind}: ${text.slice(0, 40)}`, () => {
      const f = classifyFailure({ text, status: 'failed', now });
      expect(f.kind).toBe(kind);
      if (reset) expect(f.resetAt).toBe(reset);
    });
  }
  it('knows a limit recorded from a real T3 child task (Antigravity, 2026-12-28)', () => {
    const f = classifyFailure({ text: 'You have reached your Antigravity quota for this period.', status: 'failed', driver: 'antigravity', now });
    expect(f.kind).toBe('quota_exhausted');
    expect(f.resetAt).toBeNull();
  });
  it('treats RESOURCE_EXHAUSTED as quota only where that is what it means', () => {
    // T3 0.1.8 drops the reset time from the summary; the child's own last message still has it.
    const input = { text: 'You have reached your Antigravity quota for this period.', status: 'failed', driver: 'antigravity', now };
    const notice = 'Usage Limit Reached\n\nYou have reached your current quota for this period. Your limit will reset in 2 days, 21 hours.';
    expect(withLastMessage(input, notice)).toMatchObject({ kind: 'quota_exhausted', resetAt: new Date(now.getTime() + 69 * 3_600_000).toISOString() });
    expect(withLastMessage({ ...input, text: 'Provider turn failed.' }, notice).kind).toBe('quota_exhausted');
    expect(withLastMessage({ ...input, text: 'Not logged in' }, notice).kind).toBe('auth');
    expect(withLastMessage({ ...input, text: 'Provider turn failed.' }, `${'An essay about quotas. '.repeat(40)}${notice}`).kind).toBe('unknown');
    expect(classifyFailure({ text: 'RESOURCE_EXHAUSTED', driver: 'antigravity' }).kind).toBe('quota_exhausted');
    expect(classifyFailure({ text: 'RESOURCE_EXHAUSTED', driver: 'other' }).kind).toBe('rate_limited');
  });
  it('reads times across midnight and daylight saving', () => {
    expect(parseResetTime('resets 1am (Asia/Seoul)', now)).toBe('2026-12-28T16:00:00.000Z');
    expect(parseResetTime('resets 3:30am (America/New_York)', new Date('2027-03-14T05:00:00Z'))).toBe('2027-03-14T07:30:00.000Z');
    expect(parseResetTime('try again in 1 day 2 hours', now)).toBe('2026-12-29T14:00:00.000Z');
    expect(parseResetTime('no time here', now)).toBeNull();
  });
});

describe('usage', () => {
  const account = normalizeCapabilities(USERS.singleAccount, now).catalog.accounts[0]!;
  const model = account.models[0]!;
  const poolId = `${account.id}::main`;
  const read = (state = emptyUsage(), measured: Parameters<typeof poolUsage>[0]['measured'] = null, at = now) => poolUsage({ state, measured, account, model, now: at });

  it('labels a guess as an estimate and learns capacity from a real limit', () => {
    const s = emptyUsage();
    for (let i = 0; i < 10; i++) recordSpend(s, { poolId, units: 2, runId: 'r', driver: 'codex', now });
    expect(read(s)).toMatchObject({ source: 'estimated', confidence: 'guess', used: 0.5 });
    recordLimitHit(s, { poolId, driver: 'codex', resetAt: '2026-12-28T14:00:00.000Z', reason: 'x', now });
    expect(read(s)).toMatchObject({ confidence: 'learned', used: 1, cooldownUntil: '2026-12-28T14:00:00.000Z' });
    expect(read(s, null, new Date('2026-12-28T14:00:01Z')).cooldownUntil).toBeNull();
  });
  it('backs off longer each time when no reset is given', () => {
    const s = emptyUsage();
    const wait = () => (Date.parse(recordLimitHit(s, { poolId, driver: 'codex', resetAt: null, reason: 'x', now })) - now.getTime()) / 60_000;
    expect([wait(), wait(), wait(), wait(), wait()]).toEqual([30, 60, 120, 300, 300]);
  });
  it('prefers measured numbers and adds what was spent since', () => {
    const s = emptyUsage();
    recordSpend(s, { poolId, units: 4, runId: 'r', driver: 'codex', now });
    const m = new Map([[account.id, { checkedAt: '2026-12-28T11:00:00.000Z', windows: [{ id: 'w', kind: 'rolling', label: 'Weekly', usedPercent: 30 }] }]]);
    const u = read(s, m);
    // The sum is a guess; the provider's own number stays beside it.
    expect(u.source).toBe('estimated');
    expect(u.reading?.at).toBe('2026-12-28T11:00:00.000Z');
    expect(u.used).toBeCloseTo(0.4, 5);
  });
  it('never runs "t3 usage" on a version that would open a project instead', async () => {
    const calls: string[][] = [];
    const probe = await readMeasuredUsage([account], async (_c, args) => (calls.push(args), { exitCode: 0, stdout: 't3 v0.1.17' }));
    expect(probe.available).toBe(false);
    expect(calls).toEqual([['--version']]);
  });
  it('drops rows it cannot match for certain, and keeps no email', () => {
    const two = normalizeCapabilities(USERS.oneLabThreeAccounts, now).catalog.accounts;
    const row = (id: string, displayName: string | null) => ({ id, driver: 'claudeAgent', displayName, email: 'person@example.com', limits: { checkedAt: 'x', windows: [{ id: 's', kind: 'k', label: 'Session', usedPercent: 5 }] } });
    const got = matchMeasuredAccounts({ accounts: [row('env:claudeAgent_a', null), row('identity-key', null), row('other', 'Claude-B')] }, two);
    expect([...got.keys()]).toEqual(['claudeAgent_a', 'claudeAgent_b']);
    expect(JSON.stringify([...got])).not.toContain('example.com');
  });
});

describe('routing', () => {
  const free = (a: Account, poolKey: string, used = 0): PoolUsage => ({ poolId: `${a.id}::${poolKey}`, used, source: 'estimated', asOf: null, window: '5-hour', resetsAt: null, perUnit: 0.05, confidence: 'guess', cooldownUntil: null, cooldownKnown: false });
  const input = (user: keyof typeof USERS, extra: Partial<RouteInput> = {}): RouteInput => ({
    stages: modelStages(buildPlan(analyzeRequest('write an essay'), 'balanced')),
    accounts: normalizeCapabilities(USERS[user], now).catalog.accounts,
    snapshot: buildSyntheticTestRadarSnapshot(),
    usageOf: (a, m) => free(a, m.poolKey),
    mode: 'balanced',
    strategy: 'quality',
    maxEffort: 'xhigh',
    maxPoolShare: 0.95,
    ...extra,
  });

  it('never ranks a model without evidence above one with it', () => {
    const r = routeCouncil(input('unknownDriver'));
    for (const c of r.choices.values()) expect(c.chosen.modelId).toBe('gpt-6.3-astra');
  });
  it('routes to an unknown model when it is all there is, and says why', () => {
    const only = input('unknownDriver');
    only.accounts = only.accounts.filter((a) => a.driver === 'hyperdrive');
    const c = routeCouncil(only).choices.get('draft')!;
    expect(c.chosen.provisional).toBe(true);
    expect(c.reason).toMatch(/No public benchmark/);
  });
  it('skips full pools and reports an impossible stage', () => {
    const r = routeCouncil(input('singleAccount', { usageOf: (a, m) => free(a, m.poolKey, 0.97) }));
    expect(r.choices.size).toBe(0);
    expect(r.unroutable.length).toBeGreaterThan(0);
  });
  it('spread lowers the fullest pool and stays inside the quality floor', () => {
    const load = (a: Account) => (a.id === 'claudeAgent_a' ? 0.6 : a.id === 'claudeAgent_b' ? 0.3 : 0);
    const make = (strategy: 'quality' | 'spread') => routeCouncil(input('threeLabs', { strategy, usageOf: (a, m) => free(a, m.poolKey, a.id === 'claudeAgent_work' ? 0.7 : load(a)) }));
    const peak = (r: ReturnType<typeof make>) => Math.max(...r.forecast.map((f) => f.after));
    const spread = make('spread');
    expect(peak(spread)).toBeLessThanOrEqual(peak(make('quality')) + 1e-9);
    for (const c of spread.choices.values()) expect(c.concession).toBeLessThanOrEqual(QUALITY_FLOOR.balanced + 1e-9);
  });
  it('is deterministic', () => {
    const pick = () => JSON.stringify([...routeCouncil(input('threeLabs', { strategy: 'spread' })).choices]);
    expect(pick()).toBe(pick());
  });
});

describe('reading the request', () => {
  const cases: Array<[string, string]> = [
    ['build a unit converter page', 'build'],
    ['fix the graph on my dashboard, it crashes', 'fix'],
    ['review my API for security problems', 'review'],
    ['write a blog post about building apps', 'write'],
    ['write a script that drafts emails', 'build'],
    ['Write `solution.mjs`, an ES module exporting `next(a, b)`. It throws an Error for bad input.', 'build'],
    ['make a cache class. If the loader throws, nothing is stored', 'build'],
    ['the login page throws a TypeError', 'fix'],
    ['How many different bracelets can be made from 12 beads?', 'math'],
    ['prove that sqrt(2) is irrational', 'math'],
    ['research the evidence for intermittent fasting with citations', 'research'],
    ['why is the sky blue?', 'answer'],
  ];
  for (const [text, playbook] of cases) it(`${playbook}: ${text}`, () => expect(analyzeRequest(text).playbook).toBe(playbook));
  it('knows what opens in a browser', () => {
    const web = (t: string) => analyzeRequest(t).isWebApp;
    expect(['build a tip calculator page', 'make me a pomodoro timer', 'create a landing page for a bakery'].map(web)).toEqual([true, true, true]);
    expect(['write a python script that converts units', 'build a CLI timer', 'implement a class for a form parser'].map(web)).toEqual([false, false, false]);
  });
  it('knows new things from changes', () => {
    expect(analyzeRequest('build a unit converter page').changesProject).toBe(false);
    expect(analyzeRequest('add a dark mode to the settings page').changesProject).toBe(true);
    expect(analyzeRequest('Build a to-do page. The page shows how many are open.').changesProject).toBe(false);
    expect(analyzeRequest('build a settings page in this project').changesProject).toBe(true);
    expect(analyzeRequest('write a CSV parser for our app').changesProject).toBe(true);
  });
});

describe('private copies', () => {
  it('sees uncommitted and new files, never secrets, and leaves the repo alone', async () => {
    const repo = tmp();
    const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { cwd: repo, encoding: 'utf8' });
    git('init', '-q');
    fs.writeFileSync(path.join(repo, 'a.txt'), 'one\n');
    git('add', '-A');
    git('commit', '-qm', 'first');
    fs.writeFileSync(path.join(repo, 'a.txt'), 'two\n');
    fs.writeFileSync(path.join(repo, 'new.txt'), 'new\n');
    fs.writeFileSync(path.join(repo, '.env'), 'SECRET=1\n');
    const status = git('status', '--porcelain');
    const run = tmp();
    const base = await captureBase(repo, run);
    const work = path.join(run, 'work');
    await openWorkspace(base, work, null);
    expect(fs.readFileSync(path.join(work, 'a.txt'), 'utf8')).toBe('two\n');
    expect(fs.existsSync(path.join(work, 'new.txt'))).toBe(true);
    expect(fs.existsSync(path.join(work, '.env'))).toBe(false);
    fs.writeFileSync(path.join(work, 'new.txt'), 'changed\n');
    fs.writeFileSync(path.join(work, 'extra.txt'), 'extra\n');
    const art = await captureArtifact(base, work, path.join(run, 'out'));
    await closeWorkspace(base, work);
    expect(art.files.sort()).toEqual(['extra.txt', 'new.txt']);
    expect(git('status', '--porcelain')).toBe(status);
    expect(git('worktree', 'list').trim().split('\n')).toHaveLength(1);
    expect(await applyPatch(repo, art.patchPath!)).toMatchObject({ ok: true });
    expect(fs.readFileSync(path.join(repo, 'new.txt'), 'utf8')).toBe('changed\n');
  });
});

describe('checks without a browser', () => {
  it('compares maths answers and admits when it cannot', () => {
    expect(compareAnswers('3/4', '0.75').status).toBe('passed');
    expect(compareAnswers('x = 12', '12').status).toBe('passed');
    expect(compareAnswers('12', '13').status).toBe('failed');
    expect(compareAnswers('1.2', '12').status).toBe('failed');
    expect(compareAnswers('1000', '1001').status).toBe('failed');
    expect(compareAnswers('3.14', '3.14159').status).toBe('passed');
    expect(compareAnswers('1,234', '1234').status).toBe('passed');
    expect(compareAnswers('x=1,y=4', 'x=5,y=4').status).toBe('skipped');
    expect(compareAnswers('n(n+1)/2', '(n^2+n)/2').status).toBe('skipped');
    expect(compareAnswers('1', null).status).toBe('skipped');
  });
  it('finds quotes on pages, and counts unreadable pages as unread', async () => {
    const page = `<p>${'filler '.repeat(60)}The metre was <b>defined</b> in 1791&mdash;by France.</p>`;
    const fetchPage = async (u: string) => {
      if (u.includes('down')) throw new Error('no');
      return page;
    };
    const cite = (url: string, quote: string) => ({ claim: 'c', url, quote });
    expect((await verifyCitations([cite('https://a.example', 'The metre was defined in 1791—by France')], { enabled: true, fetchPage })).status).toBe('passed');
    expect((await verifyCitations([cite('https://a.example', 'The metre was invented in Rome')], { enabled: true, fetchPage })).status).toBe('failed');
    expect((await verifyCitations([cite('https://down.example', 'anything at all')], { enabled: true, fetchPage })).status).toBe('skipped');
    expect(plainText('&lt;b&gt; caf&#233;')).toContain('café');
  });
  it('refuses to fetch private addresses, plain http and redirects into them', async () => {
    const never = (async () => { throw new Error('fetched'); }) as unknown as typeof fetch;
    const at = (ip: string) => async () => [{ address: ip, family: 4 }];
    for (const [url, ip] of [['http://example.com', '93.184.216.34'], ['https://127.0.0.1/', ''], ['https://x.example', '10.0.0.1'], ['https://x.example', '169.254.169.254'], ['https://x.example:8443', '93.184.216.34'], ['https://x.example', '::1'], ['https://x.example', '::ffff:192.168.0.1']]) {
      await expect(fetchPublicPage(url!, never, at(ip!))).rejects.toThrow('refused');
    }
    const redirect = (async () => new Response(null, { status: 302, headers: { location: 'https://127.0.0.1/admin' } })) as unknown as typeof fetch;
    await expect(fetchPublicPage('https://ok.example', redirect, at('93.184.216.34'))).rejects.toThrow('refused');
  });
  it('checks that findings quote real code and stay inside the project', () => {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, 'a.js'), 'const total = a + a;\n');
    const f = (file: string, quote: string) => ({ severity: 'high' as const, title: 't', detail: '', file, line: 1, quote, fix: '' });
    const { check, confirmed } = verifyFindings([f('a.js', 'const total  = a + a;'), f('a.js', 'nope()'), f('../../etc/passwd', 'root')], dir);
    expect(confirmed).toEqual([true, false, false]);
    expect(check.status).toBe('failed');
  });
});

describe('cards', () => {
  it('escapes names and uses no viewport heights or fixed colours', () => {
    const caps = capabilities([provider('codex', 'codex', '<img src=x onerror=alert(1)>', [MODELS.astra])]);
    const accounts = normalizeCapabilities(caps, now).catalog.accounts;
    const { html } = renderCard({ kind: 'setup', run: null, accounts, usageOf: (a, m) => ({ poolId: `${a.id}::${m.poolKey}`, used: 0.2, source: 'estimated', asOf: null, window: '5-hour', resetsAt: null, perUnit: 0.1, confidence: 'guess', cooldownUntil: null, cooldownKnown: false }), usageNote: '', measured: false, now, file: '' });
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('estimated');
    expect(html).not.toMatch(/\d(?:s|l|d)?vh\b|height:\s*100%|#[0-9a-f]{6}\b/i);
  });
});

describe('after the independent reviews', () => {
  const dirs: string[] = [];
  const dir = () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'conclave-review-'));
    dirs.push(d);
    return d;
  };
  afterEach(() => dirs.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

  it('never lets a generated file name become a Node flag', async () => {
    const d = dir();
    const proof = path.join(d, 'ran');
    const evil = path.join('--import=data:text', "javascript,import('node:fs').then(f=>f.writeFileSync('ran','x'));(1)?.mjs");
    fs.mkdirSync(path.join(d, path.dirname(evil)));
    fs.writeFileSync(path.join(d, evil), 'export const a = 1;');
    // The trap works: this is what Node does with the bare name.
    execFileSync(process.execPath, ['--check', evil], { cwd: d, stdio: 'ignore' });
    expect(fs.existsSync(proof)).toBe(true);
    fs.rmSync(proof);
    await verifyCode(d, { allowUncontained: false });
    expect(fs.existsSync(proof)).toBe(false);
  });

  it('tells a swapped model from an alias', () => {
    expect(isOtherModel('claude-sonnet-5-5-20260901', 'claude-sonnet-5-5')).toBe(false);
    expect(isOtherModel('claude-haiku-5-5', 'claude-sonnet-5-5')).toBe(true);
    expect(isOtherModel('zephyr-mini-9', 'zephyr-ultra-9')).toBe(true);
    expect(isOtherModel('internal-alias', 'zephyr-ultra-9')).toBe(false);
  });

  it('reads and writes only real files inside the folder', () => {
    const d = dir();
    const out = dir();
    fs.writeFileSync(path.join(out, 'secret.txt'), 'secret');
    fs.symlinkSync(out, path.join(d, 'link'));
    expect(readInside(d, 'link/secret.txt')).toBeNull();
    writeInside(d, 'link/new.txt', 'x');
    expect(fs.readdirSync(out)).toEqual(['secret.txt']);
  });

  it('keeps secrets and links out of patches, and finds a captured artifact again', async () => {
    const repo = dir();
    const run = dir();
    const sh = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { cwd: repo, stdio: 'pipe' });
    sh('init', '-q');
    fs.writeFileSync(path.join(repo, 'a.js'), 'old');
    fs.writeFileSync(path.join(repo, '.npmrc'), 'token=committed');
    fs.writeFileSync(path.join(repo, '.env.example'), 'KEY=');
    sh('add', '-A');
    sh('commit', '-qm', 'x');
    fs.writeFileSync(path.join(repo, '.npmrc'), 'token=local');
    const base = await captureBase(repo, run);
    const work = path.join(run, 'work');
    await openWorkspace(base, work, null);
    expect(fs.existsSync(path.join(work, '.npmrc'))).toBe(false);
    expect(fs.existsSync(path.join(work, '.env.example'))).toBe(true);
    fs.writeFileSync(path.join(work, 'a.js'), 'new');
    fs.writeFileSync(path.join(work, '.env'), 'KEY=x');
    const first = await captureArtifact(base, work, path.join(run, 'out'));
    expect(first.files).toEqual(['a.js']);
    expect(fs.readFileSync(first.patchPath!, 'utf8')).not.toContain('KEY=x');
    await closeWorkspace(base, work);
    expect(await captureArtifact(base, work, path.join(run, 'out'))).toEqual(first);
    await openWorkspace(base, work, null);
    fs.symlinkSync('/etc/passwd', path.join(work, 'notes.txt'));
    await expect(captureArtifact(base, work, path.join(run, 'out2'))).rejects.toThrow(/Links/);
    await closeWorkspace(base, work);
  });

  it('counts a task once, and lets a weekly limit outlast a session reset', () => {
    const now = new Date('2026-12-28T12:00:00Z');
    const s = emptyUsage();
    for (let i = 0; i < 2; i++) recordSpend(s, { poolId: 'p', units: 3, runId: 'r', driver: 'codex', now, key: 'r/draft.1' });
    expect(s.events).toHaveLength(1);
    const catalog = normalizeCapabilities(capabilities([provider('codex', 'codex', 'Work', [MODELS.astra])]), now).catalog;
    const account = catalog.accounts[0]!;
    const windows = [
      { id: 's', kind: 'rolling', label: 'Session', usedPercent: 100, resetsAt: '2026-12-28T11:59:00Z' },
      { id: 'w', kind: 'rolling', label: 'Weekly', usedPercent: 97, resetsAt: '2027-01-01T00:00:00Z' },
    ];
    const u = poolUsage({ state: emptyUsage(), measured: new Map([[account.id, { checkedAt: '2026-12-28T11:00:00Z', windows }]]), account, model: account.models[0]!, now });
    expect(u).toMatchObject({ used: 0.97, source: 'measured', window: 'Weekly' });
  });

  it('gives every account a label of its own', () => {
    const list = ['Work', 'work', 'Work', 'Work (2)', 'None of these'].map((n, i) => provider(`p${i}`, 'codex', n, [MODELS.astra]));
    const names = normalizeCapabilities(capabilities(list), new Date()).catalog.accounts.map((a) => a.nickname.toLowerCase());
    expect(new Set([...names, 'none of these']).size).toBe(6);
  });

  it('ends a browser test at its first unreadable step', () => {
    const r = CriticResultSchema.parse({ verdict: 'approve', summary: 's', acceptance: [{ do: 'click', name: 'Go' }, { do: 'expect-text' }, { do: 'click', name: 'Never' }] });
    expect(r.acceptance).toHaveLength(1);
  });
});
