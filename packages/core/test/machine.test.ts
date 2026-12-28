import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadPreferences, loadRun, parseRequest, readJsonLines, getConclavePaths, CHILD_MARKER, type Action, type CouncilOptions } from '../src/index.js';
import { capabilities, failedCheck, FakeHost, MODELS, passed, provider, revise, USERS, type UserName } from './fake-host.js';

const hosts: FakeHost[] = [];
function host(user: UserName | object, options: Partial<CouncilOptions> = {}): FakeHost {
  const h = new FakeHost(typeof user === 'string' ? USERS[user] : user, options);
  hosts.push(h);
  return h;
}
afterEach(() => hosts.splice(0).forEach((h) => h.dispose()));

const isType = <T extends Action['type']>(a: Action, type: T): Extract<Action, { type: T }> => {
  expect(a.type, JSON.stringify(a).slice(0, 600)).toBe(type);
  return a as Extract<Action, { type: T }>;
};
const runOf = (h: FakeHost, a: Action) => loadRun(h.home, a.runId!);
const auditOf = (h: FakeHost) => readJsonLines<{ event: string }>(getConclavePaths(h.home).auditPath).map((e) => e.event);

describe('consent', () => {
  it('never offers accounts that cannot run child tasks, and tolerates garbage', async () => {
    const h = host('someDisabled');
    await h.run('write a poem');
    expect(h.asked[0]!.labels[0]).toEqual(['Work-Claude', 'None of these']);
  });

  it('uses only the accounts that were ticked', async () => {
    const h = host('threeLabs');
    h.answers = { accounts_1: ['Home-Claude'], accounts_2: ['None of these'] };
    await h.run('max: write an essay about bridges');
    expect(new Set(h.calls.map((c) => c.args.target.providerInstanceId))).toEqual(new Set(['claudeAgent_home']));
  });

  it('does not run when nothing is ticked', async () => {
    const h = host('threeLabs');
    h.answers = { accounts_1: ['None of these'], accounts_2: ['None of these'] };
    const end = isType(await h.run('write a poem'), 'final');
    expect(runOf(h, end).status).toBe('cancelled');
    expect(h.calls).toHaveLength(0);
  });

  it('rejects an answer that is not one of the choices', async () => {
    const h = host('twoLabs');
    h.answers = { accounts_1: ['All of them please'] };
    await expect(h.run('write a poem')).rejects.toThrow(/not one of the choices/);
    expect(h.calls).toHaveLength(0);
  });

  it('accepts comma-joined labels and numbers from hosts without a question tool', async () => {
    const h = host('twoLabs');
    h.answers = { accounts_1: ['Work-Claude, Personal-ChatGPT'], mode: ['2'] };
    const end = await h.run('write a poem');
    expect([...runOf(h, end).approved].sort()).toEqual(['claudeAgent', 'codex']);
    expect(runOf(h, end).mode).toBe('eco');
  });

  it('remembers per project, and never adds a new account to a remembered choice', async () => {
    const h = host('twoLabs');
    h.answers = { remember: ['This project'], accounts_1: ['Work-Claude'] };
    await h.run('write a poem');
    const asked = h.asked.length;
    h.caps = capabilities([...USERS.twoLabs.providers, provider('codex_new', 'codex', 'New-ChatGPT', [MODELS.astra])]);
    h.council.sync(h.caps);
    const end = await h.run('write another poem');
    expect(h.asked.length).toBe(asked);
    expect(runOf(h, end).approved).toEqual(['claudeAgent']);
    // "accounts" asks again on demand.
    await h.run({ request: 'write a third poem', askAccounts: true });
    expect(h.asked.length).toBeGreaterThan(asked);
  });

  it('keeps a remembered choice when an account is renamed, because IDs identify it', async () => {
    const h = host('singleAccount');
    h.answers = { remember: ['Everywhere'] };
    await h.run('write a poem');
    h.caps = capabilities([provider('codex', 'codex', 'Renamed', [MODELS.astra])]);
    h.council.sync(h.caps);
    const end = await h.run('write a poem');
    expect(runOf(h, end).stages[0]!.choice!.chosen.nickname).toBe('Renamed');
  });

  it('forgets nothing into a wider list when preferences are corrupt', () => {
    const h = host('twoLabs');
    fs.writeFileSync(getConclavePaths(h.home).preferencesPath, '{"schemaVersion":2,"everywhere":{"accounts":"*"}}');
    expect(loadPreferences(h.home).everywhere).toBeNull();
  });
});

describe('the brain does not trust the conductor', () => {
  it('halts when a child ran on another account', async () => {
    const h = host('threeLabs');
    h.tamper = (r) => ({ ...r, providerInstanceId: 'codex_2', model: 'gpt-6.3-astra' });
    h.answers = { accounts_1: ['Work-Claude'], accounts_2: ['None of these'] };
    const end = isType(await h.run('write a poem'), 'final');
    expect(runOf(h, end).status).toBe('failed');
    expect(end.cancelTaskIds).toEqual(['task-1']);
    expect(auditOf(h)).toContain('allowlist.violation');
    expect(h.calls).toHaveLength(1);
  });

  it('halts when T3 says another model did the work, and accepts an alias of the right one', async () => {
    const swapped = host('singleAccount');
    swapped.tamper = (r) => ({ ...r, executedModel: 'claude-haiku-5-5' });
    expect(runOf(swapped, await swapped.run('eco: write a poem')).status).toBe('failed');
    const alias = host('singleAccount');
    alias.tamper = (r) => ({ ...r, executedModel: 'some-internal-alias' });
    expect(runOf(alias, await alias.run('eco: write a poem')).status).toBe('done');
  });

  it('keeps the good results of a batch that also holds a bad report', async () => {
    const h = host('singleAccount');
    const a = isType(await h.follow(await h.start('eco: write a poem'), (x) => x.type === 'delegate'), 'delegate');
    const good = { actionId: a.tasks[0]!.actionId, result: h.delegate(a.tasks[0]!.arguments) };
    await expect(h.council.report(a.runId!, [good, { actionId: 'draft.9', result: { status: 'completed' } }])).rejects.toThrow(/Unknown actionId/);
    expect(runOf(h, a).attempts[0]!.status).not.toBe('issued');
  });

  it('accepts no result before a report has named the account, model and task', async () => {
    const h = host('singleAccount');
    const a = isType(await h.follow(await h.start('eco: write a poem'), (x) => x.type === 'delegate'), 'delegate');
    h.delegate(a.tasks[0]!.arguments); // the result file exists
    const failed = { actionId: a.tasks[0]!.actionId, result: { status: 'failed', summary: 'You have hit your usage limit.' } };
    const next = await h.council.report(a.runId!, [failed]);
    expect(next.type).not.toBe('final');
    expect(runOf(h, next).stages[0]).toMatchObject({ result: null, artifact: null });
  });

  it('asks for a lost task with the same request ID instead of buying another', async () => {
    const h = host('singleAccount');
    const a = isType(await h.follow(await h.start('eco: write a poem'), (x) => x.type === 'delegate'), 'delegate');
    const again = isType(await h.council.report(a.runId!, [{ actionId: a.tasks[0]!.actionId, result: { error: 'MCP request timed out' } }]), 'delegate');
    expect(again.tasks[0]!.arguments).toEqual(a.tasks[0]!.arguments);
    expect(runOf(h, again).attempts).toHaveLength(1);
  });

  it('treats a plan-only request as one, and never raises the saved task limit', async () => {
    const h = host('singleAccount');
    await h.follow(await h.council.start({ request: 'plan: build a clock page', planOnly: false }));
    expect(h.calls).toHaveLength(0);
    const b = await h.council.start({ request: 'write a poem', maxTasks: 40 });
    expect(runOf(h, b).budget).toBe(h.council.settings().maxChildTasks);
  });

  it('does not take another chat’s run when resuming', async () => {
    const h = host('singleAccount');
    await h.council.start({ request: 'write a poem', threadId: 'chat-a' });
    await expect(h.council.resume({ threadId: 'chat-b' })).rejects.toThrow(/No unfinished run belongs to this chat/);
    expect((await h.council.resume({ threadId: 'chat-a' })).type).toBeTruthy();
  });

  it('needs the account in the report and refuses unknown actions', async () => {
    const h = host('singleAccount');
    const a = isType(await h.follow(await h.start('write a poem'), (x) => x.type === 'delegate'), 'delegate');
    const id = a.runId!;
    await expect(h.council.report(id, [{ actionId: a.tasks[0]!.actionId, result: { status: 'completed', summary: 'done' } }])).rejects.toThrow(/which account/);
    await expect(h.council.report(id, [{ actionId: 'draft.9', result: { status: 'completed' } }])).rejects.toThrow(/Unknown actionId/);
  });

  it('counts a repeated report once', async () => {
    const h = host('singleAccount');
    const a = isType(await h.follow(await h.start('eco: write a poem'), (x) => x.type === 'delegate'), 'delegate');
    const report = { actionId: a.tasks[0]!.actionId, result: h.delegate(a.tasks[0]!.arguments) };
    await h.council.report(a.runId!, [report, report]);
    const end = isType(await h.council.report(a.runId!, [report]), 'final');
    expect(runOf(h, end).attempts).toHaveLength(1);
  });

  it('refuses to start inside a child task', async () => {
    const h = host('twoLabs');
    await expect(h.start(`${CHILD_MARKER} build a thing`)).rejects.toThrow(/already a Conclave child/);
    await h.run('write a poem');
    await expect(h.start({ request: 'write a poem', threadId: 'child-1' })).rejects.toThrow(/already a Conclave child/);
    expect(auditOf(h)).toContain('recursion.refused');
  });

  it('never hides who may be asked: critics and judges see no author', async () => {
    const h = host('threeLabs');
    await h.run('max: write an essay about bridges');
    const blind = h.calls.filter((c) => /critique|audit|judge/.test(c.stage));
    expect(blind.length).toBeGreaterThanOrEqual(3);
    for (const c of blind) expect(c.brief).not.toMatch(/claude|gpt|gemini|anthropic|openai|google|Work-|Personal-/i);
  });

  it('shows the two judges the candidates in opposite order', async () => {
    const h = host('threeLabs');
    const end = await h.run('max: write an essay about bridges');
    const labels = runOf(h, end).attempts.filter((a) => a.stageId.startsWith('judge')).map((a) => Object.values(a.labels));
    expect(labels[0]).toEqual([...labels[1]!].reverse());
  });
});

describe('limits', () => {
  const limitAuthor = async (h: FakeHost, request = 'write an essay about bridges') => {
    // The draft succeeds, then its author's account runs dry before the repair.
    h.child = (stage, _b, call) => {
      if (stage === 'critique') return revise();
      if (stage === 'draft' && !h.limited.size) setImmediate(() => undefined);
      if (stage === 'draft') queueMicrotask(() => h.limited.add(call.args.target.providerInstanceId));
      return null;
    };
    return h.follow(await h.start(request), (a) => a.type === 'ask' && a.actionId !== 'ask.1');
  };

  it('stops at a checkpoint, then swaps the account without redoing finished stages', async () => {
    const h = host('oneLabThreeAccounts');
    const stop = isType(await limitAuthor(h), 'ask');
    expect(stop.questions[0]!.question).toMatch(/reached its limit/);
    const labels = stop.questions[0]!.options.map((o) => o.label);
    expect(labels[0]).toMatch(/^Switch to Claude-/);
    expect(labels).toContain('Wait and continue');
    const before = h.calls.length;
    h.answers = { next: [labels[0]!] };
    const end = isType(await h.follow(stop), 'final');
    const run = runOf(h, end);
    expect(run.status).toBe('done');
    expect(h.calls.slice(before).map((c) => c.stage)).toEqual(['repair']);
    expect(h.calls.filter((c) => c.stage === 'draft')).toHaveLength(1);
    expect(h.limited.has(h.calls.at(-1)!.args.target.providerInstanceId)).toBe(false);
  });

  it('keeps switching between approved accounts after one yes', async () => {
    const h = host('oneLabThreeAccounts');
    let tasks = 0;
    h.child = (stage, _b, call) => {
      if (stage === 'draft' && ++tasks <= 2) h.limited.add(call.args.target.providerInstanceId);
      return stage === 'draft' && tasks <= 2 ? "You've hit your session limit · resets 5:20pm (Europe/Berlin)" : null;
    };
    const stop = isType(await h.follow(await h.start('write an essay about bridges'), (a) => a.type === 'ask' && a.actionId !== 'ask.1'), 'ask');
    const labels = stop.questions[0]!.options.map((o) => o.label);
    expect(labels).toContain('Switch as often as needed');
    // Nothing but the account would change, so "Re-plan" would be the same offer twice.
    expect(labels).not.toContain('Re-plan without it');
    h.answers = { next: ['Switch as often as needed'] };
    const asked = h.asked.length;
    const end = isType(await h.follow(stop), 'final');
    expect(runOf(h, end).status).toBe('done');
    expect(h.asked.length - asked).toBe(1);
    expect(new Set(h.calls.filter((c) => c.stage === 'draft').map((c) => c.args.target.providerInstanceId)).size).toBe(3);
  });

  it('re-plans on the other lab and says what that costs', async () => {
    const h = host('twoLabs');
    const stop = isType(await limitAuthor(h), 'ask');
    const replan = stop.questions[0]!.options.find((o) => o.label === 'Re-plan without it')!;
    expect(replan.description).toMatch(/Expected quality .*benchmark estimate/);
    h.answers = { next: ['Re-plan without it'] };
    const end = await h.follow(stop);
    expect(runOf(h, end).status).toBe('done');
  });

  it('waits by schedule, resumes after the reset, and keeps finished work', async () => {
    const h = host('singleAccount');
    const stop = isType(await limitAuthor(h), 'ask');
    h.answers = { next: ['Wait and continue'] };
    const pause = isType(await h.follow(stop), 'pause');
    expect(h.schedules).toHaveLength(1);
    const { schedule, prompt } = h.schedules[0] as { schedule: { type: string; runAt: string }; prompt: string };
    expect(prompt).toContain(pause.runId);
    // "Try again in 2 hours 10 minutes" plus a minute of slack.
    expect(Date.parse(schedule.runAt) - h.clock).toBe(131 * 60_000);
    h.clock = Date.parse(schedule.runAt);
    h.limited.clear();
    h.child = () => null;
    h.fresh();
    const end = await h.follow(await h.council.resume({ runId: pause.runId! }));
    expect(runOf(h, end).status).toBe('done');
    expect(h.calls.filter((c) => c.stage === 'draft')).toHaveLength(1);
    // One that hit the limit, one after the reset.
    expect(h.calls.filter((c) => c.stage === 'critique')).toHaveLength(2);
  });

  it('resuming early gives the choices back', async () => {
    const h = host('singleAccount');
    const stop = await limitAuthor(h);
    h.answers = { next: ['Wait and continue'] };
    const pause = await h.follow(stop);
    const again = isType(await h.council.resume({ threadId: 'thread-main' }), 'ask');
    expect(again.runId).toBe(pause.runId);
  });

  it('finishes with what is done, marked partial', async () => {
    const h = host('singleAccount');
    const stop = await limitAuthor(h);
    h.answers = { next: ['Finish with what is done'] };
    const end = isType(await h.follow(stop), 'final');
    expect(end.message).toContain('Answer from draft');
    expect(end.message).toContain('partial run');
  });

  it('spread mode carries on by itself when quality allows, and remembers the cooldown', async () => {
    const h = host('oneLabThreeAccounts');
    h.answers = { strategy: ['Spread evenly'] };
    h.child = (stage) => (stage === 'critique' ? revise() : null);
    h.limited.add('claudeAgent_a');
    const end = isType(await h.run('write an essay about bridges'), 'final');
    expect(runOf(h, end).status).toBe('done');
    expect(h.asked).toHaveLength(1);
    const probes = h.calls.filter((c) => c.args.target.providerInstanceId === 'claudeAgent_a').length;
    expect(probes).toBeLessThanOrEqual(1);
    await h.run('write an essay about tunnels');
    expect(h.calls.filter((c) => c.args.target.providerInstanceId === 'claudeAgent_a')).toHaveLength(probes);
  });

  it('uses a hot spare without asking', async () => {
    const h = host('oneLabThreeAccounts');
    fs.writeFileSync(getConclavePaths(h.home).preferencesPath, JSON.stringify({ schemaVersion: 2, settings: { hotSpares: ['claudeAgent_b', 'claudeAgent_c', 'claudeAgent_a'] } }));
    h.limited.add('claudeAgent_a');
    const end = isType(await h.run('write an essay about bridges'), 'final');
    expect(h.asked).toHaveLength(1);
    expect(end.message).toMatch(/took over with the same model/);
  });

  it('asks before touching an unapproved account that could help', async () => {
    const h = host('oneLabThreeAccounts');
    h.answers = { accounts_1: ['Claude-A'] };
    h.limited.add('claudeAgent_a');
    const stop = isType(await h.follow(await h.start('write an essay'), (a) => a.type === 'ask' && a.actionId !== 'ask.1'), 'ask');
    expect(stop.questions[0]!.options[0]!.label).toBe('Also allow Claude-B');
    expect(h.calls.every((c) => c.args.target.providerInstanceId === 'claudeAgent_a')).toBe(true);
    h.answers = { next: ['Also allow Claude-B'] };
    const end = await h.follow(stop);
    expect(runOf(h, end).status).toBe('done');
    expect(auditOf(h)).toContain('allowlist.extended');
  });

  it('lets siblings finish before asking', async () => {
    const h = host('threeLabs');
    h.child = (stage) => (stage === 'draft_a' ? "You've hit your session limit · resets 5:20pm (Europe/Berlin)" : null);
    const stop = isType(await h.follow(await h.start('max: write an essay about bridges'), (a) => a.type === 'ask' && a.questions[0]!.id === 'next'), 'ask');
    const run = runOf(h, stop);
    expect(run.stages.filter((s) => s.role === 'maker' && s.state === 'done').length).toBeGreaterThan(0);
    expect(run.attempts.some((a) => a.status === 'running')).toBe(false);
  });
});

describe('failures', () => {
  it('asks once more after an unusable result, with the reason in the brief', async () => {
    const h = host('singleAccount');
    let n = 0;
    h.child = (stage) => (stage === 'draft' && n++ === 0 ? { raw: 'not json' } : null);
    const end = await h.run('eco: write a poem');
    expect(runOf(h, end).status).toBe('done');
    expect(h.calls[1]!.brief).toMatch(/earlier attempt was unusable/);
    expect(new Set(h.calls.map((c) => c.args.clientRequestId)).size).toBe(2);
  });

  it('does not mistake a finished text about limits for a limit', async () => {
    const h = host('singleAccount');
    h.child = (stage) => (stage === 'draft' ? { summary: 'Usage limit reached is the topic.', answer: "You've hit your usage limit: a poem" } : null);
    const end = await h.run('eco: write a poem about quota');
    expect(runOf(h, end).status).toBe('done');
    expect(h.calls).toHaveLength(1);
  });

  it('takes the reset time from the last message of the failed child', async () => {
    const h = host('singleAccount');
    const a = isType(await h.follow(await h.start('eco: write a poem'), (x) => x.type === 'delegate'), 'delegate');
    h.child = () => 'You have reached your quota for this period.';
    const started = h.delegate(a.tasks[0]!.arguments);
    const failed = { ...started, status: 'failed', summary: 'You have reached your quota for this period.', lastMessage: 'Usage Limit Reached. Your limit will reset in 2 days, 21 hours.' };
    const next = await h.council.report(a.runId!, [{ actionId: a.tasks[0]!.actionId, result: failed }]);
    const left = Date.parse(runOf(h, next).stop!.resumeAt!) - h.clock;
    expect(Math.round(left / 3_600_000)).toBe(69);
  });

  it('drops a signed-out account and says so', async () => {
    const h = host('twoLabs');
    h.child = (stage) => (stage === 'draft' ? 'Not logged in · Please run /login' : null);
    const stop = isType(await h.follow(await h.start('write an essay'), (a) => a.type === 'ask' && a.actionId !== 'ask.1'), 'ask');
    expect(stop.questions[0]!.question).toMatch(/signed out/);
  });

  it('moves on by itself when a model is not offered to the account', async () => {
    const h = host('singleAccount');
    h.child = (stage, _b, call) => (call.args.target.model === 'gpt-6.3-astra' ? 'The model gpt-6.3-astra is not available on this plan' : null);
    const end = await h.run('write an essay');
    expect(runOf(h, end).status).toBe('done');
    expect(h.calls.at(-1)!.args.target.model).toBe('gpt-6.2-sol');
  });

  it('survives a restart in the middle and reissues the same request ID', async () => {
    const h = host('singleAccount');
    const a = isType(await h.follow(await h.start('eco: write a poem'), (x) => x.type === 'delegate'), 'delegate');
    h.delegate(a.tasks[0]!.arguments); // started, but the conductor died before reporting
    h.fresh();
    const again = isType(await h.council.next(a.runId!), 'delegate');
    expect(again.tasks[0]!.arguments).toEqual(a.tasks[0]!.arguments);
    await h.follow(again);
    expect(h.calls).toHaveLength(1);
  });

  it('waits for children without polling, and wakes with the task list', async () => {
    const h = host('singleAccount');
    const a = isType(await h.follow(await h.start('eco: write a poem'), (x) => x.type === 'delegate'), 'delegate');
    const done = h.delegate(a.tasks[0]!.arguments);
    const wait = isType(await h.council.report(a.runId!, [{ actionId: a.tasks[0]!.actionId, result: { ...done, status: 'running', workState: 'working' } }]), 'wait');
    expect(wait.tasks[0]!.taskId).toBe('task-1');
    isType(await h.council.report(a.runId!, [{ actionId: a.tasks[0]!.actionId, result: done }]), 'final');
  });

  it('cancel stops children, keeps finished work and starts nothing new', async () => {
    const h = host('twoLabs');
    const a = isType(await h.follow(await h.start('write an essay'), (x) => x.type === 'delegate' && x.tasks[0]!.actionId === 'critique.1'), 'delegate');
    const r = h.delegate(a.tasks[0]!.arguments);
    await h.council.report(a.runId!, [{ actionId: 'critique.1', result: { ...r, status: 'running', workState: 'working' } }]);
    const end = isType(await h.council.cancel(a.runId!), 'final');
    expect(end.cancelTaskIds).toEqual([r.taskId]);
    expect(end.message).toMatch(/Answer from draft/);
    const late = await h.council.report(a.runId!, [{ actionId: 'critique.1', result: r }]);
    expect(late.type).toBe('final');
  });
});

describe('modes and trust', () => {
  it('eco spends one call when checks pass and two when one fails', async () => {
    const h = host('twoLabs');
    await h.run('eco: build a unit converter web page');
    expect(h.calls.map((c) => c.stage)).toEqual(['draft']);
    const h2 = host('twoLabs', { verifyStage: async (_r, s) => [s.subject === 'draft' ? failedCheck() : passed()] });
    const end = await h2.run('eco: build a unit converter web page');
    expect(h2.calls.map((c) => c.stage)).toEqual(['draft', 'repair']);
    expect(runOf(h2, end).final!.trust).toBe('verified');
  });

  it('keeps the earlier version when a repair breaks more', async () => {
    const h = host('twoLabs', { verifyStage: async (_r, s) => (s.subject === 'draft' ? [passed('a'), failedCheck('b')] : [failedCheck('a'), failedCheck('b')]) });
    const end = await h.run('eco: build a unit converter web page');
    expect(runOf(h, end).final).toMatchObject({ stageId: 'draft', trust: 'issues' });
  });

  it('after a serious finding, only a check that failed before proves the repair', async () => {
    const run = async (before: 'passed' | 'failed') => {
      const h = host('twoLabs', { verifyStage: async (_r, s) => [{ ...(s.subject === 'draft' && before === 'failed' ? failedCheck() : passed()), by: 'critic' as const }] });
      h.child = (stage) => (stage === 'critique' ? revise() : null);
      return runOf(h, await h.run('build a unit converter web page')).final!;
    };
    expect(await run('passed')).toMatchObject({ stageId: 'repair', trust: 'checked' });
    expect(await run('failed')).toMatchObject({ stageId: 'repair', trust: 'verified' });
  });

  it('never says verified without a check that ran', async () => {
    const h = host('twoLabs', { verifyStage: async () => [] });
    const end = await h.run('write an essay about bridges');
    expect(runOf(h, end).final!.trust).toBe('reviewed');
    const h2 = host('twoLabs', { verifyStage: async () => [passed('tests', 'author')] });
    expect(runOf(h2, await h2.run('build a csv parser script')).final!.trust).toBe('checked');
  });

  it('asks before a Max run and can step down', async () => {
    const h = host('threeLabs');
    h.answers = { confirm: ['Use a smaller mode'] };
    const end = await h.run('max: write an essay about bridges');
    expect(runOf(h, end).mode).toBe('balanced');
  });

  it('plan only starts nothing', async () => {
    const h = host('threeLabs');
    const end = await h.run('plan: build a dashboard');
    expect(h.calls).toHaveLength(0);
    expect(runOf(h, end).stages.length).toBeGreaterThan(0);
    expect(end.card?.title).toMatch(/plan/);
  });

  it('respects the task budget', async () => {
    const h = host('threeLabs');
    h.child = (stage) => (stage === 'critique' ? revise() : null);
    const end = isType(await h.run({ request: 'write an essay', mode: 'balanced', maxTasks: 2 }), 'final');
    expect(h.calls).toHaveLength(2);
    expect(end.message).toMatch(/skipped: this run may use 2/);
  });

  it('puts the critic in another lab when one is approved', async () => {
    const h = host('twoLabs');
    const end = await h.run('write an essay');
    expect(runOf(h, end).stages.find((s) => s.id === 'critique')!.choice!.independence).toBe('cross-lab');
    const solo = host('singleAccount');
    const s = runOf(solo, await solo.run('write an essay')).stages.find((x) => x.id === 'critique')!;
    expect(['cross-model', 'cross-family', 'fresh-context']).toContain(s.choice!.independence);
  });
});

describe('project changes', () => {
  it('works on a copy, then applies the patch only when asked', async () => {
    const h = host('twoLabs');
    fs.writeFileSync(path.join(h.project, 'app.txt'), 'old\n');
    fs.writeFileSync(path.join(h.project, '.env'), 'SECRET=1');
    h.child = (stage, brief) => {
      if (stage !== 'draft') return null;
      const dir = brief.match(/Work only inside (\S+)\. /)![1]!;
      expect(fs.existsSync(path.join(dir, '.env'))).toBe(false);
      fs.writeFileSync(path.join(dir, 'app.txt'), 'new\n');
      return { summary: 'Fixed.' };
    };
    h.answers = { deliver: ['Keep as a patch'] };
    const kept = isType(await h.run('fix the crash in app.txt'), 'final');
    expect(fs.readFileSync(path.join(h.project, 'app.txt'), 'utf8')).toBe('old\n');
    expect(kept.message).toMatch(/unchanged/);
    h.answers = { deliver: ['Apply'] };
    await h.run('fix the crash in app.txt');
    expect(fs.readFileSync(path.join(h.project, 'app.txt'), 'utf8')).toBe('new\n');
  });

  it('delivers new work under a name nothing uses', async () => {
    const h = host('twoLabs');
    await h.run('eco: build a unit converter web page');
    await h.run('eco: build a unit converter web page');
    expect(fs.readdirSync(h.project).sort()).toEqual(['unit-converter-web', 'unit-converter-web-2']);
  });
});

describe('request parsing', () => {
  it('reads a leading mode only when it is one', () => {
    expect(parseRequest('/conclave max build me a site')).toMatchObject({ mode: 'max', prompt: 'build me a site' });
    expect(parseRequest('max flow algorithm in Rust')).toEqual({ prompt: 'max flow algorithm in Rust' });
    expect(parseRequest('plan a trip to Porto')).toEqual({ prompt: 'plan a trip to Porto' });
    expect(parseRequest('plan: max build a game')).toMatchObject({ planOnly: true, mode: 'max', prompt: 'build a game' });
    expect(parseRequest('--mode=eco spread fix it')).toMatchObject({ mode: 'eco', strategy: 'spread', prompt: 'fix it' });
  });
});
