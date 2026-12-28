import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildSyntheticTestRadarSnapshot, CHILD_MARKER, Council, type Action, type Check, type CouncilOptions, type StartInput } from '../src/index.js';

/** Synthetic T3 users. Every name here is invented. */
type RawModel = { id: string; label?: string; options?: unknown[] };
const effort = (id: string, values: string[], def: string) => ({ id, values, default: def });
export const MODELS = {
  opus: { id: 'claude-opus-5-6', label: 'Claude Opus 5.6', options: [effort('effort', ['low', 'medium', 'high', 'xhigh', 'max'], 'high')] },
  sonnet: { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', options: [effort('effort', ['low', 'medium', 'high'], 'high')] },
  haiku: { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5' },
  astra: { id: 'gpt-6.3-astra', label: 'GPT-6.3 Astra', options: [effort('reasoningEffort', ['low', 'medium', 'high', 'xhigh'], 'medium'), { id: 'fastMode', values: [true, false], default: false }] },
  sol: { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', options: [effort('reasoningEffort', ['low', 'medium', 'high'], 'medium')] },
  neon: { id: 'gemini-4-neon', label: 'Gemini 4 Neon', options: [effort('thinking', ['low', 'medium', 'high'], 'high')] },
  mystery: { id: 'zephyr-ultra-9', label: 'Zephyr Ultra 9', options: [{ id: 'warp', values: ['auto', 'ludicrous'], default: 'auto' }] },
} satisfies Record<string, RawModel>;

export function provider(id: string, driver: string, name: string, models: RawModel[], extra: Record<string, unknown> = {}) {
  return { providerInstanceId: id, driverKind: driver, displayName: name, models, canRunChildTask: true, canRunCrossProviderChildTask: true, constraints: [], ...extra };
}
export function capabilities(providers: unknown[], features: Record<string, unknown> = {}) {
  return { parentThreadId: 'thread-main', inheritedProviderInstanceId: 'x', runtimeMode: 'full-access', providers, features: { appOwnedSubagents: true, asyncPolling: true, cancellation: true, scheduledTasks: true, ...features } };
}

const { opus, sonnet, haiku, astra, sol, neon, mystery } = MODELS;
export const USERS = {
  threeLabs: capabilities([
    provider('claudeAgent_work', 'claudeAgent', 'Work-Claude', [opus, sonnet, haiku]),
    provider('claudeAgent_home', 'claudeAgent', 'Home-Claude', [opus, sonnet, haiku]),
    provider('codex_1', 'codex', 'Personal-ChatGPT', [astra, sol]),
    provider('codex_2', 'codex', 'Team-ChatGPT', [astra, sol]),
    provider('agy_one', 'antigravity', 'Gemini-1', [neon, opus]),
    provider('agy_two', 'antigravity', 'Gemini-2', [neon, opus]),
  ]),
  twoLabs: capabilities([provider('claudeAgent', 'claudeAgent', 'Work-Claude', [opus, sonnet]), provider('codex', 'codex', 'Personal-ChatGPT', [astra, sol])]),
  oneLabThreeAccounts: capabilities(['a', 'b', 'c'].map((x) => provider(`claudeAgent_${x}`, 'claudeAgent', `Claude-${x.toUpperCase()}`, [opus, sonnet, haiku]))),
  singleAccount: capabilities([provider('codex', 'codex', 'Personal-ChatGPT', [astra, sol])]),
  unknownDriver: capabilities([provider('hyperdrive_7', 'hyperdrive', 'Mystery Box', [mystery]), provider('codex', 'codex', 'Personal-ChatGPT', [astra])]),
  someDisabled: capabilities([
    provider('claudeAgent', 'claudeAgent', 'Work-Claude', [opus]),
    provider('codex', 'codex', 'Personal-ChatGPT', [astra], { canRunChildTask: false, constraints: ['Signed out'] }),
    provider('grok', 'grok', 'Grok', []),
    'garbage',
  ]),
};
export type UserName = keyof typeof USERS;

type Args = Extract<Action, { type: 'delegate' }>['tasks'][number]['arguments'];
export interface Call {
  args: Args;
  taskId: string;
  brief: string;
  stage: string;
}
export type Answers = Record<string, string[] | ((labels: string[]) => string[])>;

export const LIMIT_TEXT: Record<string, string> = {
  claudeAgent: "You've hit your session limit · resets 5:20pm (Europe/Berlin)",
  codex: "You’ve hit your usage limit. Try again in 2 hours 10 minutes.",
  // Recorded from a real child task on 2026-12-28.
  antigravity: 'You have reached your Antigravity quota for this period.',
};

export const passed = (id = 'tests', basis: Check['basis'] = 'tool'): Check => ({ id, name: id, status: 'passed', summary: 'ok', basis, artifacts: [] });
export const failedCheck = (id = 'tests'): Check => ({ id, name: id, status: 'failed', summary: 'broken', basis: 'tool', artifacts: [] });

/** Follows actions exactly as the Skill tells a real conductor to, against an in-memory T3. */
export class FakeHost {
  readonly home = fs.mkdtempSync(path.join(os.tmpdir(), 'conclave-test-'));
  readonly project = fs.mkdtempSync(path.join(os.tmpdir(), 'conclave-proj-'));
  calls: Call[] = [];
  asked: Array<{ questions: string[]; labels: string[][] }> = [];
  schedules: Array<Record<string, unknown>> = [];
  cancelled: string[] = [];
  cards: string[] = [];
  /** Accounts out of quota. */
  limited = new Set<string>();
  /** Override what a stage's child writes. Return a string to make the task fail with it. */
  child: (stage: string, brief: string, call: Call) => Record<string, unknown> | string | null = () => null;
  /** Change the T3 result before the conductor reports it. */
  tamper: (result: Record<string, unknown>, call: Call) => Record<string, unknown> = (r) => r;
  answers: Answers = {};
  clock = Date.parse('2026-12-28T12:00:00Z');
  council: Council;

  constructor(
    public caps: unknown,
    private readonly options: Partial<CouncilOptions> = {},
  ) {
    this.council = this.fresh();
  }
  /** A new brain process with the same data folder. */
  fresh(): Council {
    return (this.council = new Council({
      home: this.home,
      now: () => new Date(this.clock),
      radar: async () => buildSyntheticTestRadarSnapshot('2026-12-27T00:00:00.000Z'),
      measureUsage: async () => ({ available: false, t3Version: null, reason: 'T3 Code 0.1.18 or newer can report it.', accounts: new Map() }),
      verifyStage: async () => [passed()],
      checkWaitMs: 5000,
      ...this.options,
    }));
  }
  dispose() {
    fs.rmSync(this.home, { recursive: true, force: true });
    fs.rmSync(this.project, { recursive: true, force: true });
  }

  private seen = new Map<string, Record<string, unknown>>();
  delegate(args: Args): Record<string, unknown> {
    const known = this.seen.get(args.clientRequestId);
    if (known) return known;
    const provider = (this.caps as { providers: Array<{ providerInstanceId: string; driverKind: string; models: RawModel[]; canRunChildTask: boolean }> }).providers.find((p) => p.providerInstanceId === args.target.providerInstanceId);
    if (!provider?.canRunChildTask || !provider.models.some((m) => m.id === args.target.model)) throw new Error(`Fake T3: no such target ${JSON.stringify(args.target)}`);
    this.clock += 60_000;
    const [briefPath, resultPath] = [...args.task.matchAll(/(\/\S+?\.(?:md|json))\b/g)].map((m) => m[1]!) as [string, string];
    const brief = fs.readFileSync(briefPath, 'utf8');
    const stage = path.basename(briefPath, '.md').replace(/\.\d+$/, '');
    const call: Call = { args, taskId: `task-${this.calls.length + 1}`, brief, stage };
    this.calls.push(call);
    if (!args.task.includes(CHILD_MARKER)) throw new Error('A child must know that it is one.');
    let status = 'completed';
    let summary = 'done';
    if (this.limited.has(args.target.providerInstanceId)) {
      status = 'failed';
      summary = LIMIT_TEXT[provider.driverKind] ?? 'Usage limit reached.';
    } else {
      const out = this.child(stage, brief, call) ?? defaultResult(stage, brief);
      if (typeof out === 'string') {
        status = 'failed';
        summary = out;
      } else {
        const work = brief.match(/Work only inside (\S+)\. /)?.[1];
        if (work && !out.noFiles) fs.writeFileSync(path.join(work, 'made.txt'), `${stage}\n`, { flag: 'a' });
        if (!out.noResult) fs.writeFileSync(resultPath, typeof out.raw === 'string' ? out.raw : JSON.stringify(out));
      }
    }
    const result = this.tamper(
      { taskId: call.taskId, childThreadId: `child-${this.calls.length}`, status, workState: 'result_available', providerInstanceId: args.target.providerInstanceId, model: args.target.model, options: args.target.options, summary },
      call,
    );
    this.seen.set(args.clientRequestId, result);
    return result;
  }

  start(input: string | StartInput): Promise<Action> {
    const base = { projectDir: this.project, threadId: 'thread-main' };
    return this.council.start(typeof input === 'string' ? { request: input, ...base } : { ...base, ...input });
  }

  async run(input: string | StartInput): Promise<Action> {
    return this.follow(await this.start(input));
  }

  /** Obey actions until the brain ends the turn for good. */
  async follow(action: Action, until?: (a: Action) => boolean): Promise<Action> {
    for (let i = 0; i < 80; i++) {
      if (action.card) this.cards.push(action.card.path);
      if (until?.(action)) return action;
      const id = action.runId!;
      switch (action.type) {
        case 'sync': {
          this.council.sync(this.caps);
          action = await this.council.next(id);
          break;
        }
        case 'ask': {
          const result: Record<string, string[]> = {};
          for (const q of action.questions) {
            const labels = q.options.map((o) => o.label);
            const a = this.answers[q.id] ?? DEFAULT_ANSWERS[q.id.replace(/_\d+$/, '')];
            result[q.id] = typeof a === 'function' ? a(labels) : (a ?? [labels[0]!]);
          }
          this.asked.push({ questions: action.questions.map((q) => q.question), labels: action.questions.map((q) => q.options.map((o) => o.label)) });
          action = await this.council.report(id, [{ actionId: action.actionId, result }]);
          break;
        }
        case 'delegate': {
          const reports = action.tasks.map((t) => ({ actionId: t.actionId, result: this.delegate(t.arguments) as unknown }));
          action = await this.council.report(id, reports);
          break;
        }
        case 'schedule': {
          this.schedules.push(action.arguments);
          action = await this.council.report(id, [{ actionId: action.actionId, result: { scheduledTaskId: 's1' } }]);
          break;
        }
        case 'continue':
          action = await this.council.next(id);
          break;
        case 'final':
          this.cancelled.push(...action.cancelTaskIds);
          return action;
        default:
          return action;
      }
    }
    throw new Error('The loop did not end.');
  }
}

const DEFAULT_ANSWERS: Answers = {
  accounts: (labels) => labels.filter((l) => l !== 'None of these'),
  mode: ['Balanced (Recommended)'],
  strategy: ['Best model first'],
  remember: ['Ask every time'],
  confirm: ['Start'],
  deliver: ['Apply'],
};

export function defaultResult(stage: string, brief: string): Record<string, unknown> {
  if (/^(?:review_|merge)/.test(stage)) return { summary: 'Reviewed.', findings: [] };
  if (stage === 'architect') return { spec: 'Do it in one file.', risks: [], acceptance: [] };
  if (stage === 'critique' || stage === 'audit') return { verdict: 'approve', summary: 'Fine.', findings: [] };
  if (stage.startsWith('judge')) return { winner: 'A', scores: { A: 8, B: 6, C: 5 }, rationale: 'Better.', borrow: ['The shorter intro'] };
  return { summary: `Did ${stage}.`, ...(brief.includes('"answer"') ? { answer: `Answer from ${stage}` } : {}), finalAnswer: '42', citations: [] };
}

export const revise = (severity = 'high') => ({ verdict: 'revise', summary: 'Problem.', findings: [{ severity, title: 'Wrong total', detail: 'Adds twice.', fix: 'Add once.' }] });
