/**
 * The benchmark, run through T3 Code with your own accounts. How to: bench/README.md.
 *
 *   npx tsx bench/run.ts new --accounts "Work-Claude,Personal-ChatGPT" [--tasks a,b] [--spread] [--drafts-first a,b]   shows the forecast, spends nothing
 *   npx tsx bench/run.ts next <id> [how many]     child tasks to start now, as delegate_task arguments
 *   npx tsx bench/run.ts report <id> <key> <T3 result as JSON, or: completed | failed "message">
 *   npx tsx bench/run.ts status <id>
 *   npx tsx bench/run.ts results <id> <output folder>
 *
 * Every task runs a real Balanced council. The baselines are built around its first draft:
 *   one-shot      the council's own draft, before any check or critic
 *   other-lab     one draft by the best model of another lab
 *   self-refine   the draft's author improves its own work, with as many extra tasks as the council used
 *   eco           the draft, or its repair when a local check failed
 *   council       what the Balanced run delivered
 *
 * With --drafts-first, a task whose first draft passes every hidden test stops there: nothing built
 * on it can score higher. The tasks named after the flag run in full anyway, to measure harm.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  candidatesFor, classifyFailure, compileBrief, copyTree, Council, getConclavePaths, liveRadar, loadCatalog, loadRun, MakerResultSchema, parseResultFile,
  pointerTask, poolUsage, recordLimitHit, recordSpend, loadUsage, runInSandbox, updateUsage, verifyWebApp, type Action, type Candidate, type Run,
} from '../packages/core/src/index.js';
import { bootstrap, wilson } from './stats.js';

const SUITE = path.join(import.meta.dirname, 'suite');
const ARMS = ['one-shot', 'other-lab', 'self-refine', 'eco', 'council'] as const;
type Arm = (typeof ARMS)[number];
interface Extra { arm: 'other-lab' | 'self-refine'; n: number; status: 'issued' | 'running' | 'done' | 'failed'; target: Candidate; dir: string; briefPath: string; resultPath: string; issuedAt: string; failure?: string; retries: number }
interface TaskState { id: string; runId: string | null; extras: Extra[]; pausedUntil?: string; missing: string[]; grades: Partial<Record<Arm, { score: number; passed: boolean; detail: string }>> }
interface State { id: string; createdAt: string; accounts: string[]; spread: boolean; full?: string[]; tasks: TaskState[] }

const HOME = getConclavePaths().home;
const dirOf = (id: string) => path.join(HOME, 'bench', id);
const load = (id: string): State => JSON.parse(fs.readFileSync(path.join(dirOf(id), 'state.json'), 'utf8'));
const save = (s: State) => {
  fs.mkdirSync(dirOf(s.id), { recursive: true });
  fs.writeFileSync(path.join(dirOf(s.id), 'state.tmp'), JSON.stringify(s, null, 1));
  fs.renameSync(path.join(dirOf(s.id), 'state.tmp'), path.join(dirOf(s.id), 'state.json'));
};
const promptOf = (t: string) => fs.readFileSync(path.join(SUITE, t, 'prompt.md'), 'utf8').trim();
const allTasks = () => fs.readdirSync(SUITE, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort();
const kindOf = (t: string) => (fs.existsSync(path.join(SUITE, t, 'steps.json')) ? 'web' : fs.existsSync(path.join(SUITE, t, 'truth.mjs')) ? 'answer' : 'code');
const council = new Council({ checkWaitMs: 110_000 });
const stage = (run: Run | null, id: string) => run?.stages.find((s) => s.id === id);
const runOf = (t: TaskState) => (t.runId ? loadRun(undefined, t.runId) : null);
const failedCheck = (checks: Array<{ status: string }> = []) => checks.some((c) => c.status === 'failed');

async function candidates(state: State, weights: Record<string, number>): Promise<Candidate[]> {
  const catalog = loadCatalog();
  if (!catalog) throw new Error('No accounts yet. Run any /conclave request once, or conclave_sync_accounts.');
  const usage = loadUsage();
  return candidatesFor(
    { id: 'x', role: 'maker', weights, effort: 'high', independentOf: [] },
    {
      stages: [], accounts: catalog.accounts.filter((a) => state.accounts.includes(a.nickname)), snapshot: await liveRadar(), mode: 'balanced', strategy: 'quality', maxEffort: 'xhigh', maxPoolShare: 0.95,
      usageOf: (account, model) => poolUsage({ state: usage, measured: null, account, model, now: new Date() }),
    },
  ).sort((a, b) => Number(a.provisional) - Number(b.provisional) || b.utility - a.utility);
}

/** Answer the council's questions from the bench's fixed settings. The person approved the accounts when they started the bench. */
async function drive(state: State, t: TaskState, action: Action): Promise<Action> {
  for (;;) {
    if (action.type === 'continue') action = await council.next(t.runId!);
    else if (action.type === 'ask') {
      const answers: Record<string, string[]> = {};
      for (const q of action.questions) {
        const labels = q.options.map((o) => o.label);
        const pick = (...wanted: RegExp[]) => wanted.map((w) => labels.find((l) => w.test(l))).find(Boolean);
        if (q.id.startsWith('accounts')) {
          const mine = labels.filter((l) => state.accounts.includes(l));
          answers[q.id] = mine.length ? mine : ['None of these'];
        } else if (q.id === 'next') {
          const choice = pick(/^Switch as often/, /^Switch to/, /^Re-plan/, /^Try again/);
          if (!choice) { t.pausedUntil = runOf(t)?.stop?.resumeAt ?? new Date(Date.now() + 30 * 60_000).toISOString(); return action; }
          answers[q.id] = [choice];
        } else answers[q.id] = [pick(/^Balanced/, state.spread ? /^Spread/ : /^Best model/, /^Ask every/, /^Start/, /^Keep/) ?? labels[0]!];
      }
      action = await council.report(t.runId!, [{ actionId: action.actionId, result: answers }]);
    } else return action;
  }
}

function brief(state: State, t: TaskState, arm: Extra['arm'], n: number, target: Candidate, retries = 0): Extra {
  const run = runOf(t)!;
  const root = path.join(dirOf(state.id), t.id, `${arm}-${n}${retries ? `-r${retries}` : ''}`);
  const work = path.join(root, 'files');
  fs.mkdirSync(work, { recursive: true });
  const writes = run.intake.producesFiles;
  const before = n === 0 ? null : versionOf(t, n - 1);
  if (before?.dir) copyTree(before.dir, work);
  const checks = (n === 1 ? stage(run, 'verify')?.checks ?? [] : []).map((c) => `- ${c.status.toUpperCase()} ${c.name}: ${c.summary}`);
  let text = compileBrief({
    role: 'maker', playbook: run.intake.playbook, prompt: run.prompt, isWebApp: run.intake.isWebApp, resultPath: path.join(root, 'result.json'), workDir: writes ? work : null, writes, hasProject: false,
    spec: null, inputs: before?.result ? [{ name: 'Your earlier answer', text: JSON.stringify(before.result, null, 1) }] : [], checks, findings: [], borrow: [], retryNote: null,
  });
  if (n > 0) text = text.replace('## Your task\n', `## Your task\nYou did this before. ${writes ? 'Your folder holds your finished work.' : 'Your earlier answer is below.'} Review it critically, try to prove it wrong, test it, and fix every real problem. If nothing is wrong, keep it. The original task was:\n`);
  fs.writeFileSync(path.join(root, 'brief.md'), text);
  const extra: Extra = { arm, n, status: 'issued', target, dir: work, briefPath: path.join(root, 'brief.md'), resultPath: path.join(root, 'result.json'), issuedAt: new Date().toISOString(), retries };
  t.extras.push(extra);
  return extra;
}

/** Version 0 is the council's draft; later ones are the author's own rounds. */
function versionOf(t: TaskState, n: number): { dir: string | null; result: Record<string, unknown> | null } {
  if (n === 0) { const d = stage(runOf(t), 'draft'); return { dir: d?.artifact?.dir ?? null, result: d?.result ?? null }; }
  const e = t.extras.find((x) => x.arm === 'self-refine' && x.n === n && x.status === 'done');
  return { dir: e?.dir ?? null, result: e ? (parseResultFile(fs.readFileSync(e.resultPath, 'utf8')) as Record<string, unknown>) : null };
}

const argsOf = (state: State, t: TaskState, e: Extra) => ({
  task: pointerTask(e.briefPath, e.resultPath), title: `Bench: ${t.id}, ${e.arm}`, mode: 'async', role: 'implementation', interactionMode: 'default',
  clientRequestId: `bench:${state.id}:${t.id}:${e.arm}:${e.n}:${e.retries}`, target: { providerInstanceId: e.target.accountId, model: e.target.modelId, options: e.target.options },
});
const extraKey = (t: TaskState, e: Extra) => `${t.id}/${e.arm}.${e.n}.${e.retries}`;
/** What the council spent after the draft; the baseline gets the same. */
const extraTasks = (run: Run) => run.attempts.filter((a) => a.status === 'done' && a.stageId !== 'draft').length;

/** Drafts first: a perfect draft ends the task, unless it was named in advance to run in full. */
async function held(state: State, t: TaskState): Promise<boolean> {
  if (!state.full || state.full.includes(t.id) || stage(runOf(t), 'draft')?.state !== 'done') return false;
  const { dir, result } = versionOf(t, 0);
  t.grades['one-shot'] ??= await grade(t.id, dir, result);
  return t.grades['one-shot'].passed;
}

async function pending(state: State, t: TaskState): Promise<Array<{ key: string; arguments: unknown }>> {
  const out: Array<{ key: string; arguments: unknown }> = [];
  if (t.pausedUntil && Date.parse(t.pausedUntil) > Date.now()) return out;
  delete t.pausedUntil;
  if (await held(state, t)) return out;
  let action: Action;
  if (!t.runId) {
    const folder = path.join(dirOf(state.id), t.id, 'delivered');
    fs.mkdirSync(folder, { recursive: true });
    action = await council.start({ request: promptOf(t.id), projectDir: folder, threadId: null, mode: 'balanced', strategy: state.spread ? 'spread' : 'quality', askAccounts: true });
    t.runId = action.runId;
    save(state);
  } else action = await council.next(t.runId);
  action = await drive(state, t, action);
  if (action.type === 'delegate') for (const task of action.tasks) out.push({ key: `${t.id}/council.${task.actionId}`, arguments: task.arguments });
  const run = runOf(t)!;
  const draft = stage(run, 'draft');
  if (state.full && !state.full.includes(t.id) && draft?.state !== 'done') return out;
  const live = (arm: Extra['arm'], n: number) => t.extras.find((e) => e.arm === arm && e.n === n && e.status !== 'failed');
  if (draft?.choice && !t.missing.includes('other-lab') && !live('other-lab', 0)) {
    const other = (await candidates(state, draft.weights)).find((c) => c.lab !== draft.choice!.chosen.lab);
    if (other) brief(state, t, 'other-lab', 0, other, t.extras.filter((e) => e.arm === 'other-lab').length);
    else t.missing.push('other-lab');
  }
  if (action.type === 'final' && !t.missing.includes('self-refine')) {
    for (let n = 1; n <= extraTasks(run); n++) {
      const e = live('self-refine', n);
      if (e?.status === 'done') continue;
      if (!e) {
        const same = (await candidates(state, draft!.weights)).find((c) => c.modelId === draft!.choice!.chosen.modelId);
        if (same) brief(state, t, 'self-refine', n, same, t.extras.filter((x) => x.arm === 'self-refine' && x.n === n).length);
        else t.pausedUntil = new Date(Date.now() + 30 * 60_000).toISOString();
      }
      break;
    }
  }
  for (const e of t.extras) if (e.status === 'issued') out.push({ key: extraKey(t, e), arguments: argsOf(state, t, e) });
  return out;
}

async function reportOne(state: State, key: string, result: Record<string, unknown>): Promise<void> {
  const [id, rest] = [key.slice(0, key.indexOf('/')), key.slice(key.indexOf('/') + 1)];
  const t = state.tasks.find((x) => x.id === id);
  if (!t) throw new Error(`Unknown key ${key}`);
  if (rest.startsWith('council.')) {
    const actionId = rest.slice('council.'.length);
    const a = runOf(t)!.attempts.find((x) => x.id === actionId);
    if (!a) throw new Error(`Unknown key ${key}`);
    await council.report(t.runId!, [{ actionId, result: { taskId: a.taskId ?? `bench:${key}`, workState: result.status === 'running' ? 'working' : 'result_available', providerInstanceId: a.target.accountId, model: a.target.modelId, ...result } }]);
    const after = runOf(t)!.attempts.find((x) => x.id === actionId)!;
    if (result.status !== 'running' && (after.status === 'running' || after.status === 'issued')) throw new Error(`The council did not accept the report for ${key}. Is its taskId the one that was started?`);
    return;
  }
  const e = t.extras.find((x) => extraKey(t, x) === key);
  if (!e) throw new Error(`Unknown key ${key}`);
  if (result.status === 'running') { e.status = 'running'; return; }
  const parsed = fs.existsSync(e.resultPath) ? MakerResultSchema.safeParse(parseResultFile(fs.readFileSync(e.resultPath, 'utf8'))) : null;
  e.status = parsed?.success ? 'done' : 'failed';
  const units = e.target.units;
  const now = new Date();
  if (parsed?.success) { await updateUsage(undefined, (s) => recordSpend(s, { poolId: e.target.poolId, units, runId: `bench-${state.id}`, driver: e.target.driver, now })); return; }
  const failure = classifyFailure({ text: String(result.summary ?? ''), status: String(result.status), driver: e.target.driver, now });
  e.failure = `${failure.kind}: ${failure.evidence}`;
  if (failure.kind === 'quota_exhausted' || failure.kind === 'rate_limited') await updateUsage(undefined, (s) => void recordLimitHit(s, { poolId: e.target.poolId, driver: e.target.driver, resetAt: failure.resetAt, reason: failure.evidence, now }));
  else if (t.extras.filter((x) => x.arm === e.arm && x.n === e.n).length >= 3) t.missing.push(e.arm);
}

export async function grade(task: string, dir: string | null, result: Record<string, unknown> | null): Promise<{ score: number; passed: boolean; detail: string }> {
  const from = path.join(SUITE, task);
  const no = (detail: string) => ({ score: 0, passed: false, detail });
  if (kindOf(task) === 'answer') {
    const truth = String(((await import(pathToFileURL(path.join(from, 'truth.mjs')).href)) as { default: () => string }).default());
    const clean = (s: unknown) => String(s ?? '').replace(/[\s`*$]/g, '').replace(/^\\boxed\{(.*)\}$/, '$1').replace(/^x=|\.$/g, '');
    const ok = clean(result?.finalAnswer) === clean(truth);
    return { score: Number(ok), passed: ok, detail: ok ? 'exact' : `answered ${clean(result?.finalAnswer).slice(0, 60) || 'nothing'}` };
  }
  if (!dir || !fs.existsSync(dir)) return no('no files');
  const box = fs.mkdtempSync(path.join(os.tmpdir(), 'conclave-grade-'));
  try {
    copyTree(dir, box);
    if (kindOf(task) === 'web') {
      const steps = JSON.parse(fs.readFileSync(path.join(from, 'steps.json'), 'utf8')) as Parameters<typeof verifyWebApp>[2][number]['steps'][];
      const checks = await verifyWebApp(box, path.join(box, '.shots'), steps.map((s) => ({ steps: s, basis: 'independent' as const, strict: true })));
      if (checks.some((c) => c.id === 'web-runner' || c.id === 'web-browser')) throw new Error(checks.map((c) => c.summary).join('; '));
      const bad = checks.filter((c) => c.status !== 'passed');
      return { score: (checks.length - bad.length) / checks.length, passed: bad.length === 0, detail: bad.map((c) => `${c.id}: ${c.summary}`).join(' | ').slice(0, 400) || `${checks.length} checks` };
    }
    if (!fs.existsSync(path.join(box, 'solution.mjs'))) return no('no solution.mjs');
    fs.copyFileSync(path.join(from, 'tests.mjs'), path.join(box, 'hidden-tests.mjs'));
    fs.copyFileSync(path.join(SUITE, 'check.mjs'), path.join(box, 'check.mjs'));
    const res = await runInSandbox({ workspaceDir: box, command: process.execPath, args: ['hidden-tests.mjs'], timeoutMs: 240_000 });
    const line = res.stdout.trim().split('\n').at(-1) ?? '';
    if (!line.startsWith('{"passed"')) return no(`crashed: ${(res.stderr || res.stdout).trim().split('\n').at(-1)?.slice(0, 120) ?? (res.timedOut ? 'timeout' : 'no output')}`);
    const r = JSON.parse(line) as { passed: number; total: number; failed: string[] };
    return { score: r.passed / r.total, passed: r.passed === r.total, detail: `${r.passed}/${r.total}${r.failed.length ? `: ${r.failed.slice(0, 5).join('; ')}` : ''}`.slice(0, 400) };
  } finally {
    fs.rmSync(box, { recursive: true, force: true });
  }
}

const seconds = (from: string, file: string) => (fs.existsSync(file) ? Math.max(0, (fs.statSync(file).mtimeMs - Date.parse(from)) / 1000) : 0);
function costs(t: TaskState): Record<Arm, { tasks: number; units: number; seconds: number }> {
  const run = runOf(t)!;
  const done = run.attempts.filter((a) => a.status === 'done');
  const sum = (list: Array<{ units: number; s: number }>) => ({ tasks: list.length, units: list.reduce((a, b) => a + b.units, 0), seconds: list.reduce((a, b) => a + b.s, 0) });
  const of = (ids: string[]) => done.filter((a) => ids.includes(a.stageId)).map((a) => ({ units: a.target.units, s: seconds(a.issuedAt, a.resultPath) }));
  const ex = (arm: string) => t.extras.filter((e) => e.arm === arm && e.status === 'done').map((e) => ({ units: e.target.units, s: seconds(e.issuedAt, e.resultPath) }));
  return { 'one-shot': sum(of(['draft'])), 'other-lab': sum(ex('other-lab')), 'self-refine': sum([...of(['draft']), ...ex('self-refine')]), eco: sum(of(failedCheck(stage(run, 'verify')?.checks) ? ['draft', 'repair'] : ['draft'])), council: sum(of(done.map((a) => a.stageId))) };
}

async function gradeTask(t: TaskState): Promise<void> {
  const run = runOf(t)!;
  if (run.status !== 'done') return;
  const last = t.extras.filter((e) => e.arm === 'self-refine' && e.status === 'done').length;
  const final = stage(run, run.final?.stageId ?? '');
  const alt = t.extras.find((e) => e.arm === 'other-lab' && e.status === 'done');
  const of: Partial<Record<Arm, { dir: string | null; result: Record<string, unknown> | null }>> = {
    'one-shot': versionOf(t, 0), council: { dir: final?.artifact?.dir ?? null, result: final?.result ?? null },
    ...(last >= extraTasks(run) ? { 'self-refine': versionOf(t, last) } : {}),
    ...(alt ? { 'other-lab': { dir: alt.dir, result: parseResultFile(fs.readFileSync(alt.resultPath, 'utf8')) as Record<string, unknown> } } : {}),
  };
  for (const arm of Object.keys(of) as Arm[]) t.grades[arm] ??= await grade(t.id, of[arm]!.dir, of[arm]!.result);
  // Eco spends its repair only on a failed local check. The council's repair also saw the critic, so eco is only graded where no repair was needed.
  if (!failedCheck(stage(run, 'verify')?.checks)) t.grades.eco = t.grades['one-shot'];
}

function reportText(state: State): { json: unknown; md: string } {
  const done = state.tasks.filter((t) => t.grades.council && t.grades['one-shot'] && t.grades['other-lab'] && t.grades['self-refine']);
  const rows = ARMS.filter((a) => a !== 'eco').map((arm) => {
    const g = done.map((t) => t.grades[arm]!), c = done.map((t) => costs(t)[arm]), n = done.length;
    const mean = (f: (i: number) => number) => (n ? g.reduce((s, _, i) => s + f(i), 0) / n : 0);
    const passed = g.filter((x) => x.passed).length;
    return { arm, n, passed, interval: wilson(passed, n), score: mean((i) => g[i]!.score) * 100, tasks: mean((i) => c[i]!.tasks), units: mean((i) => c[i]!.units), seconds: mean((i) => c[i]!.seconds) };
  });
  const pairs = (['one-shot', 'other-lab', 'self-refine'] as const).map((arm) => {
    const d = done.map((t) => (t.grades.council!.score - t.grades[arm]!.score) * 100);
    return { against: arm, wins: d.filter((x) => x > 0.01).length, ties: d.filter((x) => Math.abs(x) <= 0.01).length, losses: d.filter((x) => x < -0.01).length, mean: d.reduce((a, b) => a + b, 0) / (d.length || 1), interval: bootstrap(d) };
  });
  const f = (x: number, k = 1) => x.toFixed(k);
  const models = (t: TaskState) => { const r = runOf(t)!; const m = (id: string) => stage(r, id)?.choice?.chosen.modelLabel ?? 'none'; return { author: m('draft'), critic: m('critique'), other: t.extras.find((e) => e.arm === 'other-lab')?.target.modelLabel ?? 'none', verdict: String(stage(r, 'critique')?.result?.verdict ?? 'none'), trust: r.final?.trust ?? 'none' }; };
  const md = [
    `# Benchmark ${state.id}`, '', `Live runs through T3 Code. ${done.length} of ${state.tasks.length} tasks finished in every arm. ${state.spread ? 'Spread evenly.' : 'Best model first.'} Usage units are estimates, not provider numbers.`, '',
    '| Arm | All hidden tests passed | 95 % interval | Mean score | Child tasks | Units (est.) | Model time |', '|---|---|---|---|---|---|---|',
    ...rows.map((r) => `| ${r.arm} | ${r.passed} of ${r.n} | ${f(r.interval[0] * 100, 0)} to ${f(r.interval[1] * 100, 0)} % | ${f(r.score)} | ${f(r.tasks)} | ${f(r.units)} | ${f(r.seconds / 60)} min |`), '',
    '## Council against each baseline', '', '| Baseline | Better | Same | Worse | Mean difference, points | 95 % interval |', '|---|---|---|---|---|---|',
    ...pairs.map((p) => `| ${p.against} | ${p.wins} | ${p.ties} | ${p.losses} | ${p.mean >= 0 ? '+' : ''}${f(p.mean, 2)} | ${f(p.interval[0], 2)} to ${f(p.interval[1], 2)} |`), '',
    '## Per task', '', `| Task | ${ARMS.join(' | ')} | Author, critic, other lab | Critic said | Label |`, `|---|${ARMS.map(() => '---').join('|')}|---|---|---|`,
    ...state.tasks.filter((t) => t.runId).map((t) => { const m = models(t); return `| ${t.id} | ${ARMS.map((a) => (t.grades[a] ? f(t.grades[a]!.score * 100, 0) : '–')).join(' | ')} | ${m.author}, ${m.critic}, ${m.other} | ${m.verdict} | ${m.trust} |`; }), '',
    '## Failed hidden tests', '', ...state.tasks.flatMap((t) => ARMS.filter((a) => a !== 'eco' && t.grades[a] && !t.grades[a]!.passed).map((a) => `- ${t.id}, ${a}: ${t.grades[a]!.detail}`)), '',
  ].join('\n');
  const first = state.tasks.filter((t) => t.grades['one-shot']);
  const good = first.filter((t) => t.grades['one-shot']!.passed), bad = first.filter((t) => !t.grades['one-shot']!.passed);
  const ran = (list: TaskState[]) => list.filter((t) => t.grades.council);
  const count = (list: TaskState[], arm: Arm) => { const g = list.filter((t) => t.grades[arm]); return `${g.filter((t) => t.grades[arm]!.passed).length} of ${g.length}`; };
  const draftsFirst = !state.full ? '' : [
    '## Drafts first', '', `The first draft passed every hidden test in ${good.length} of ${first.length} tasks (95 % interval ${wilson(good.length, first.length || 1).map((x) => f(x * 100, 0)).join(' to ')} %).`, '',
    `| First draft | Then the council passed | Then self-refine passed | Other lab passed |`, '|---|---|---|---|',
    `| Had a fault (${bad.length}) | ${count(bad, 'council')} | ${count(bad, 'self-refine')} | ${count(bad, 'other-lab')} |`,
    `| Perfect, run in full (${ran(good).length} of ${good.length}) | ${count(ran(good), 'council')} | ${count(ran(good), 'self-refine')} | ${count(ran(good), 'other-lab')} |`, '',
    'The tables below hold only the tasks that ran in full. Faulty drafts are over-represented there, so their averages do not describe all 20 tasks.', '',
  ].join('\n');
  return { md: md.replace('| Arm |', `${draftsFirst ? `${draftsFirst}\n` : ''}| Arm |`), json: { id: state.id, createdAt: state.createdAt, spread: state.spread, rows, pairs, tasks: state.tasks.filter((t) => t.runId).map((t) => ({ task: t.id, ...models(t), grades: t.grades, costs: costs(t) })) } };
}

const [command, ...rest] = process.argv.slice(2);
const flag = (n: string) => { const i = rest.indexOf(`--${n}`); return i < 0 ? undefined : (rest[i + 1] ?? ''); };
if (command === 'new') {
  const accounts = (flag('accounts') ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const known = loadCatalog()?.accounts.filter((a) => a.usable).map((a) => a.nickname) ?? [];
  if (accounts.length === 0 || accounts.some((a) => !known.includes(a))) throw new Error(`Name the accounts it may use with --accounts. Known: ${known.join(', ') || 'none yet, run /conclave accounts first'}`);
  const tasks = flag('tasks')?.split(',') ?? allTasks();
  const state: State = { id: new Date().toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '-'), createdAt: new Date().toISOString(), accounts, spread: rest.includes('--spread'), ...(flag('drafts-first') === undefined ? {} : { full: flag('drafts-first')!.split(',') }), tasks: tasks.map((id) => ({ id, runId: null, extras: [], missing: [], grades: {} })) };
  const top = (await candidates(state, { agentic_coding: 0.5, algorithmic_coding: 0.25, instruction_following: 0.25 }))[0];
  save(state);
  console.log(`${state.id}\n${tasks.length} tasks. Expect 4 to 6 child tasks each: ${tasks.length * 4} to ${tasks.length * 6} in total${top ? `, mostly ${top.modelLabel}` : ''}.\nOnly these accounts are used: ${accounts.join(', ')}.\nNothing is spent until you start what "next" prints.`);
} else if (command === 'next') {
  const state = load(rest[0]!), limit = Number(rest[1] ?? 4), out: Array<{ key: string; arguments: unknown }> = [];
  for (const t of state.tasks) {
    if (out.length >= limit) break;
    out.push(...(await pending(state, t)));
    save(state);
  }
  console.log(JSON.stringify(out.slice(0, limit)));
} else if (command === 'report') {
  const state = load(rest[0]!);
  const raw = rest[2]!;
  await reportOne(state, rest[1]!, raw.startsWith('{') ? JSON.parse(raw) : { status: raw, summary: rest[3] ?? '' });
  save(state);
} else if (command === 'status') {
  const state = load(rest[0]!);
  for (const t of state.tasks) { const r = runOf(t); console.log(`${t.id}: council ${r ? `${r.status} (${r.attempts.map((a) => `${a.id}=${a.status}`).join(' ')})` : 'not started'}; ${t.extras.map((e) => `${e.arm}.${e.n}=${e.status}`).join(' ')}${t.pausedUntil ? ` paused until ${t.pausedUntil}` : ''}`); }
} else if (command === 'results') {
  const state = load(rest[0]!);
  for (const t of state.tasks) if (t.runId) { await gradeTask(t); save(state); }
  const { md, json } = reportText(state);
  fs.mkdirSync(rest[1]!, { recursive: true });
  fs.writeFileSync(path.join(rest[1]!, 'report.md'), md);
  fs.writeFileSync(path.join(rest[1]!, 'results.json'), `${JSON.stringify(json, null, 1)}\n`);
  console.log(md);
} else if (command === 'self-test') {
  // The graders accept every reference solution.
  for (const id of rest.length ? rest : allTasks().filter((x) => kindOf(x) !== 'web')) {
    const ref = path.join(SUITE, id, 'reference.mjs'), box = fs.mkdtempSync(path.join(os.tmpdir(), 'conclave-ref-'));
    if (fs.existsSync(ref)) fs.copyFileSync(ref, path.join(box, 'solution.mjs'));
    const truth = kindOf(id) === 'answer' ? String(((await import(pathToFileURL(path.join(SUITE, id, 'truth.mjs')).href)) as { default: () => string }).default()) : null;
    const g = await grade(id, box, { finalAnswer: truth });
    fs.rmSync(box, { recursive: true });
    console.log(id, g.passed ? 'ok' : `WRONG ${g.detail}`);
    if (!g.passed) process.exitCode = 1;
  }
} else console.log('Commands: new, next, report, status, results, self-test. See bench/README.md.');
