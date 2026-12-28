import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { RadarSnapshot } from '../types.js';
import { inferLabFromLabel, resolveModelIdentity } from '../radar/identity.js';
import { ensureDir, readInside, sha256Hex, writeFileAtomic } from '../storage.js';
import {
  CHILD_MARKER,
  compileBrief,
  parseResultFile,
  pointerTask,
  schemaFor,
  type ArchitectResult,
  type BrowserStep,
  type CriticResult,
  type Finding,
  type JudgeResult,
  type MakerResult,
  type ReviewResult,
} from './briefs.js';
import { writeCard, type Card, type CardKind } from './cards.js';
import { coverageOf, normalizeCapabilities, poolIdOf, type Account, type Catalog, type CatalogModel } from './host.js';
import { classifyFailure, withLastMessage, type Failure } from './limits.js';
import { analyzeRequest, buildPlan, EXTRA_DRAFT_LIMIT, modelStages, PLAYBOOKS, resolveMode, type Playbook } from './plan.js';
import { hasSeparatePools, poolLabel } from './pools.js';
import { findSavedChoice, loadCatalog, loadPreferences, rememberChoice, saveCatalog, savePreferences, type Mode, type ModeChoice, type Remember, type Settings, type Strategy } from './prefs.js';
import { candidatesFor, QUALITY_FLOOR, routeCouncil, swapsFor, type Candidate, type RouteInput, type RouteResult } from './router.js';
import {
  audit,
  checksFor,
  inFlight,
  isOver,
  listRuns,
  loadRun,
  newRunId,
  PROTOCOL_VERSION,
  runDir,
  saveRun,
  stageOf,
  tasksUsed,
  TRUST_TEXT,
  trustMeaning,
  withRun,
  type Attempt,
  type FinalInfo,
  type Question,
  type Run,
  type StageState,
  type StopInfo,
} from './run.js';
import { activeCooldown, loadUsage, poolUsage, readMeasuredUsage, recordLimitHit, recordSpend, settleUnits, updateUsage, type PoolUsage, type UsageProbe, type UsageState } from './usage.js';
import { compareAnswers, runMathCheck, verifyChange, verifyCitations, verifyCode, verifyFindings, verifyWebApp, type AcceptanceSet, type Check } from './verify.js';
import { applyPatch, captureArtifact, captureBase, closeWorkspace, copyTree, deliverNew, openWorkspace, type Artifact, type Base } from './workspace.js';

// --- What the conductor is told to do ---------------------------------------

export interface DelegateArgs {
  task: string;
  title: string;
  mode: 'async';
  role: string;
  interactionMode: 'default';
  clientRequestId: string;
  target: { providerInstanceId: string; model: string; options: Record<string, string | boolean> };
}

export type Action = { runId: string | null; protocol: number; card?: Card } & (
  | { type: 'sync'; do: string }
  | { type: 'ask'; actionId: string; do: string; questions: Array<Omit<Question, 'id'> & { id: string }>; plainText: string }
  | { type: 'delegate'; do: string; tasks: Array<{ actionId: string; arguments: DelegateArgs }> }
  | { type: 'wait'; do: string; tasks: Array<{ actionId: string; taskId: string | null; title: string }> }
  | { type: 'continue'; do: string }
  | { type: 'schedule'; actionId: string; do: string; arguments: Record<string, unknown> }
  | { type: 'pause'; do: string; message: string }
  | { type: 'final'; do: string; message: string; cancelTaskIds: string[] }
);

export class ProtocolError extends Error {}

export interface StartInput {
  request: string;
  projectDir?: string | null;
  threadId?: string | null;
  playbook?: Playbook;
  mode?: ModeChoice;
  strategy?: Strategy;
  maxTasks?: number;
  planOnly?: boolean;
  /** Ask for accounts even when a choice is remembered. */
  askAccounts?: boolean;
}

export interface CouncilOptions {
  home?: string;
  now?: () => Date;
  /** The benchmark snapshot, or null when there is no real data. */
  radar?: () => Promise<RadarSnapshot | null>;
  measureUsage?: (accounts: Account[]) => Promise<UsageProbe>;
  /** The thread this process serves, when the host says. */
  hostThreadId?: string | null;
  /** How long one call may wait for local checks. */
  checkWaitMs?: number;
  verifyStage?: (run: Run, stage: StageState) => Promise<Check[]>;
}

const CATALOG_MAX_AGE_MS = 24 * 3_600_000;
const VERBS = /^(?:build|make|fix|write|review|research|solve|prove|create|implement|find|explain|compare|design|add|refactor|debug|draft|audit|improve|port|answer|code|develop|analy[sz]e|update|check)\b/i;

/** `max build me …`, `max: …`, `--mode=max …`. A bare "max flow …" stays part of the request. */
export function parseRequest(raw: string): { prompt: string; mode?: ModeChoice; planOnly?: boolean; strategy?: Strategy } {
  let rest = raw.trim().replace(/^\/conclave\b[:\s]*/i, '');
  const out: { mode?: ModeChoice; planOnly?: boolean; strategy?: Strategy } = {};
  for (let i = 0; i < 4; i++) {
    const flag = rest.match(/^(?:--?(?:mode[= ])?)(eco|balanced|max|auto|plan|spread)\b[:,]?\s*/i);
    const word = flag ?? rest.match(/^(eco|balanced|max|auto|plan(?: only)?|spread)(:\s*|\s+)/i);
    if (!word) break;
    const after = rest.slice(word[0].length);
    const certain = flag || word[2]?.startsWith(':') || VERBS.test(after) || /^(?:--|(?:eco|balanced|max|auto|plan|spread)\b)/i.test(after);
    if (!certain || !after.trim()) break;
    const key = word[1]!.toLowerCase();
    if (key.startsWith('plan')) out.planOnly = true;
    else if (key === 'spread') out.strategy = 'spread';
    else out.mode = key as ModeChoice;
    rest = after;
  }
  return { prompt: rest.trim(), ...out };
}

function realPath(p: string): string {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

function chunkEvenly<T>(items: T[], max: number): T[][] {
  const count = Math.ceil(items.length / max);
  const out: T[][] = [];
  for (let i = 0, at = 0; i < count; i++) {
    const size = Math.ceil((items.length - at) / (count - i));
    out.push(items.slice(at, at + size));
    at += size;
  }
  return out;
}

const clockText = (iso: string) => new Date(iso).toLocaleString('en-GB', { weekday: 'short', hour: '2-digit', minute: '2-digit' });
const pct = (n: number) => `${Math.round(n * 100)}%`;
const NONE = 'None of these';

const running = new Map<string, Promise<void>>();

export class Council {
  private measured: { at: number; probe: UsageProbe } | null = null;

  constructor(private readonly opts: CouncilOptions = {}) {}

  get home() {
    return this.opts.home;
  }
  now(): Date {
    return this.opts.now?.() ?? new Date();
  }
  private async snapshot() {
    return (await this.opts.radar?.()) ?? null;
  }
  settings(): Settings {
    return loadPreferences(this.home).settings;
  }

  // --- Accounts ---------------------------------------------------------------

  async sync(raw: unknown, runId?: string): Promise<{ catalog: Catalog; threadId: string | null }> {
    const { catalog, threadId } = normalizeCapabilities(raw, this.now());
    if (catalog.features.appOwnedSubagents === false) throw new ProtocolError('This T3 Code session cannot start child tasks, so Conclave cannot run here.');
    saveCatalog(catalog, this.home);
    this.measured = null;
    if (runId && threadId) {
      await withRun(this.home, runId, async () => {
        const run = loadRun(this.home, runId);
        if (run.threadId) return;
        run.threadId = threadId;
        saveRun(this.home, run, this.now());
      });
    }
    return { catalog, threadId };
  }

  private catalogFor(): Catalog | null {
    const catalog = loadCatalog(this.home);
    return catalog && this.now().getTime() - Date.parse(catalog.syncedAt) < CATALOG_MAX_AGE_MS ? catalog : null;
  }

  async usageProbe(accounts: Account[]): Promise<UsageProbe> {
    if (this.settings().usageSource === 'estimate') return { available: false, t3Version: null, reason: 'Set to estimates only.', accounts: new Map() };
    const at = this.now().getTime();
    if (!this.measured || at - this.measured.at > 5 * 60_000) this.measured = { at, probe: await (this.opts.measureUsage ?? readMeasuredUsage)(accounts) };
    return this.measured.probe;
  }

  /** Pool usage for any account and model, from one consistent reading. */
  async usageReader(accounts: Account[]): Promise<{ of: (a: Account, m: CatalogModel) => PoolUsage; probe: UsageProbe; state: UsageState }> {
    const probe = await this.usageProbe(accounts);
    const state = loadUsage(this.home);
    const { planSize } = this.settings();
    const now = this.now();
    return { probe, state, of: (account, model) => poolUsage({ state, measured: probe.available ? probe.accounts : null, account, model, planSize: planSize[account.id], now }) };
  }

  // --- Start --------------------------------------------------------------------

  async start(input: StartInput): Promise<Action> {
    const parsed = parseRequest(input.request);
    if (!parsed.prompt) throw new ProtocolError('There is no request. Say what the council should do, for example: /conclave build a unit converter page');
    const threadId = input.threadId ?? this.opts.hostThreadId ?? null;
    this.refuseNesting(input.request, threadId);
    const now = this.now();
    const settings = this.settings();
    const projectDir = input.projectDir ? realPath(input.projectDir) : null;
    if (projectDir && !fs.existsSync(projectDir)) throw new ProtocolError(`The folder ${projectDir} does not exist.`);
    const id = newRunId(now);
    const intake = analyzeRequest(parsed.prompt, input.playbook && PLAYBOOKS.includes(input.playbook) ? input.playbook : undefined);
    if (!projectDir || projectDir === realPath(os.homedir())) intake.changesProject = false;
    const run: Run = {
      schemaVersion: 2,
      protocol: PROTOCOL_VERSION,
      id,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
      threadId,
      projectDir,
      prompt: parsed.prompt,
      planOnly: Boolean(input.planOnly || parsed.planOnly),
      status: 'setup',
      intake,
      modeChoice: input.mode ?? parsed.mode ?? null,
      mode: null,
      modeWhy: '',
      strategy: input.strategy ?? parsed.strategy ?? null,
      remember: null,
      approved: [],
      approvalSource: null,
      confirmed: false,
      budget: Math.max(1, Math.min(40, settings.maxChildTasks, input.maxTasks ?? 40)),
      stages: [],
      attempts: [],
      forecast: [],
      usageNote: '',
      radar: null,
      base: null,
      blocked: [],
      ask: null,
      askCount: 0,
      chooseAccounts: Boolean(input.askAccounts),
      setupAnswers: {},
      stop: null,
      schedule: null,
      notes: [],
      cancelTasks: [],
      applyChoice: null,
      final: null,
      cardCount: 0,
      shownCards: [],
    };
    return withRun(this.home, id, async () => {
      audit(this.home, { event: 'run.started', runId: id, playbook: intake.playbook }, now);
      return this.advance(run);
    });
  }

  private refuseNesting(request: string, threadId: string | null): void {
    const nested =
      request.includes(CHILD_MARKER) ||
      (threadId !== null && listRuns(this.home).some((r) => r.attempts.some((a) => a.childThreadId === threadId)));
    if (!nested) return;
    audit(this.home, { event: 'recursion.refused', threadId }, this.now());
    throw new ProtocolError('This is already a Conclave child task. Do the task yourself; a council cannot start another council.');
  }

  // --- Protocol entry points ------------------------------------------------------

  async next(runId: string): Promise<Action> {
    const action = await withRun(this.home, runId, () => this.advance(loadRun(this.home, runId)));
    if (action.type !== 'continue') return action;
    // Local checks are running. Give them a moment, so the conductor rarely has to ask twice.
    const mine = [...running].filter(([key]) => key.startsWith(`${runId}/`)).map(([, p]) => p);
    let timer: NodeJS.Timeout | undefined;
    const limit = new Promise((r) => (timer = setTimeout(r, this.opts.checkWaitMs ?? 20_000)));
    await Promise.race([mine.length > 0 ? Promise.all(mine) : limit, limit]);
    clearTimeout(timer);
    const again = await withRun(this.home, runId, () => this.advance(loadRun(this.home, runId)));
    return again.type === 'continue' ? again : again.card ? again : { ...again, card: action.card };
  }

  async report(runId: string, reports: Array<{ actionId: string; result: unknown }>): Promise<Action> {
    await withRun(this.home, runId, async () => {
      const run = loadRun(this.home, runId);
      // Saved one by one: a bad report must not lose the good ones around it.
      const refused: string[] = [];
      for (const r of reports) {
        try {
          await this.accept(run, r.actionId, r.result);
        } catch (err) {
          if (!(err instanceof ProtocolError)) throw err;
          refused.push(err.message);
        }
        saveRun(this.home, run, this.now());
      }
      if (refused.length > 0) throw new ProtocolError(`${refused.join(' ')}${reports.length > refused.length ? ' The other reports were saved. Call conclave_next.' : ''}`);
    });
    return this.next(runId);
  }

  async cancel(runId: string): Promise<Action> {
    await withRun(this.home, runId, async () => {
      const run = loadRun(this.home, runId);
      if (!isOver(run)) {
        this.cancelInFlight(run);
        run.status = 'cancelled';
        run.ask = null;
        audit(this.home, { event: 'run.cancelled', runId }, this.now());
        await this.finish(run);
      }
      saveRun(this.home, run, this.now());
    });
    return this.next(runId);
  }

  /** Continue a stopped, waiting or interrupted run. Finished stages are never bought again. */
  async resume(input: { runId?: string; threadId?: string | null }): Promise<Action> {
    const threadId = input.threadId ?? this.opts.hostThreadId ?? null;
    const open = listRuns(this.home).filter((r) => !isOver(r));
    if (!input.runId && open.length === 0) throw new ProtocolError('There is no unfinished run to resume.');
    // Another chat's run may hold private work and its own approvals, so it is never picked silently.
    const id = input.runId ?? open.find((r) => threadId && r.threadId === threadId)?.id ?? (open.length === 1 && !open[0]!.threadId ? open[0]!.id : undefined);
    if (!id) {
      const list = open.slice(0, 5).map((r) => `${r.id} (${r.createdAt.slice(0, 16).replace('T', ' ')} UTC, ${r.projectDir ? path.basename(r.projectDir) : 'no project'})`);
      throw new ProtocolError(`No unfinished run belongs to this chat. Ask the user which one to resume, then pass its runId: ${list.join('; ')}`);
    }
    await withRun(this.home, id, async () => {
      const run = loadRun(this.home, id);
      if (run.status === 'waiting') {
        const early = run.schedule && Date.parse(run.schedule.runAt) > this.now().getTime() + 60_000;
        if (!early) {
          this.restart(run);
          run.schedule = null;
          run.notes.push('Resumed from its checkpoint.');
          audit(this.home, { event: 'run.resumed', runId: id }, this.now());
        } else {
          // Resuming early means the user wants the choices back, not another blind try.
          run.status = 'stopped';
          run.schedule = null;
        }
      }
      else if (run.status === 'stopped') {
        run.ask = null; // The choices are built again, because time has passed.
        if (run.stop?.resumeAt && Date.parse(run.stop.resumeAt) <= this.now().getTime()) {
          this.restart(run);
          run.notes.push('Resumed after the limit had reset.');
          audit(this.home, { event: 'run.resumed', runId: id }, this.now());
        }
      }
      saveRun(this.home, run, this.now());
    });
    return this.next(id);
  }

  // --- Reports --------------------------------------------------------------------

  private async accept(run: Run, actionId: string, result: unknown): Promise<void> {
    if (isOver(run)) return;
    if (run.ask?.id === actionId) return this.acceptAnswers(run, result);
    if (run.schedule?.id === actionId) {
      let r: unknown = result;
      if (typeof r === 'string') {
        const text = r;
        try {
          r = JSON.parse(text);
        } catch {
          r = { error: /error|fail|denied|reject|unknown/i.test(text) ? text : null };
        }
      }
      const o = (typeof r === 'object' && r !== null ? r : {}) as Record<string, unknown>;
      // Without the scheduler the pause still stands; the user resumes by hand.
      run.schedule.manual = Boolean(o.error || o.isError || o.status === 'failed');
      run.schedule.arranged = true;
      return;
    }
    const attempt = run.attempts.find((a) => a.id === actionId);
    if (!attempt) {
      if (/^(?:ask|schedule)\.\d+$/.test(actionId)) return; // answered twice
      throw new ProtocolError(`Unknown actionId "${String(actionId).slice(0, 60)}". Call conclave_next to see what is expected.`);
    }
    if (attempt.status !== 'issued' && attempt.status !== 'running') {
      audit(this.home, { event: 'report.late', runId: run.id, actionId }, this.now());
      return; // duplicate or stale
    }

    let value = result;
    if (typeof value === 'string') {
      const text = value;
      try {
        value = JSON.parse(text);
      } catch {
        value = { status: 'failed', summary: text };
      }
    }
    if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new ProtocolError('Pass the tool result unchanged.');
    const r = value as Record<string, unknown>;
    const str = (k: string) => (typeof r[k] === 'string' ? (r[k] as string) : null);
    const taskId = str('taskId');
    const status = str('status') ?? (r.error || r.isError ? 'failed' : null);
    if (!status) throw new ProtocolError('That result has no status. Pass the delegate_task or task_status result unchanged.');

    if (attempt.taskId && taskId && taskId !== attempt.taskId) {
      audit(this.home, { event: 'report.stale', runId: run.id, actionId, taskId }, this.now());
      return;
    }
    const instance = str('providerInstanceId');
    const model = str('model');
    const executed = str('executedModel');
    if ((instance && instance !== attempt.target.accountId) || (model && model !== attempt.target.modelId) || (executed && isOtherModel(executed, attempt.target.modelId))) {
      audit(this.home, { event: 'allowlist.violation', runId: run.id, actionId, wantAccount: attempt.target.accountId, gotAccount: instance, wantModel: attempt.target.modelId, gotModel: executed ?? model }, this.now());
      if (taskId) run.cancelTasks.push(taskId);
      this.cancelInFlight(run);
      run.status = 'failed';
      run.notes.push('A child task ran on an account or model that Conclave did not choose. The run was halted and its result discarded.');
      await this.finish(run);
      return;
    }
    if (status !== 'failed' && !(instance && model && (taskId || attempt.taskId))) throw new ProtocolError('That result does not say which account and model ran, or which task it was. Pass the full delegate_task or task_status result unchanged.');
    if (executed && !sameModelName(executed, attempt.target.modelId)) audit(this.home, { event: 'model.alias', runId: run.id, actionId, wantModel: attempt.target.modelId, gotModel: executed }, this.now());
    if (taskId) attempt.taskId = taskId;
    if (instance && model && attempt.taskId) attempt.matched = true;
    attempt.childThreadId = str('childThreadId') ?? attempt.childThreadId;
    attempt.executedModel = executed ?? attempt.executedModel;
    attempt.attention = r.hasPendingQuestion ? 'question' : r.pendingApproval ? 'approval' : null;

    const over = ['completed', 'failed', 'cancelled', 'interrupted'].includes(status) && r.workState !== 'working' && r.workState !== 'waiting_for_children';
    if (!over) {
      attempt.status = 'running';
      return;
    }
    const message = [str('summary'), str('error'), str('message')].filter(Boolean).join('\n');
    // T3 may have started the task even though the answer got lost. Asking again with the
    // same request ID returns that task, so nothing is bought twice.
    if (status === 'failed' && !attempt.taskId && (attempt.unclearStarts ?? 0) < 2) {
      const kind = classifyFailure({ text: message, status, driver: attempt.target.driver, now: this.now() }).kind;
      if (['timeout', 'overloaded', 'unknown'].includes(kind)) {
        attempt.unclearStarts = (attempt.unclearStarts ?? 0) + 1;
        audit(this.home, { event: 'task.unclear', runId: run.id, actionId, kind }, this.now());
        return;
      }
    }
    await this.settle(run, attempt, status, message, status === 'failed' ? str('lastMessage') : null);
  }

  private async settle(run: Run, attempt: Attempt, status: string, message: string, lastMessage: string | null): Promise<void> {
    const now = this.now();
    const stage = stageOf(run, attempt.stageId)!;
    attempt.endedAt = now.toISOString();
    const spent = settleUnits(attempt.target.units, now.getTime() - Date.parse(attempt.issuedAt));
    const spend = () => updateUsage(this.home, (s) => recordSpend(s, { poolId: attempt.target.poolId, units: spent, runId: run.id, key: `${run.id}/${attempt.id}`, driver: attempt.target.driver, now }));

    // A result only counts when a report proved who made it. That also saves work that T3 calls failed too late.
    const parsed = attempt.matched ? this.readResult(run, stage, attempt, status === 'completed' ? message : '') : { ok: false as const, why: 'T3 never confirmed that this task ran.' };
    // A usable result file counts even when T3 reports a late failure.
    if (parsed.ok) {
      try {
        if (attempt.workDir && run.base && this.makesFiles(run, stage)) {
          const artifact = await captureArtifact(run.base, attempt.workDir, this.dir(run, 'outputs', attempt.id));
          if (artifact.files.length === 0 && stage.role !== 'repairer') return await this.failed(run, stage, attempt, { kind: 'unknown', resetAt: null, evidence: 'It finished without writing any file.' }, true);
          stage.artifact = artifact;
        } else if (typeof parsed.value.answer === 'string') {
          const dir = this.dir(run, 'outputs', attempt.id, 'files');
          ensureDir(dir);
          fs.writeFileSync(path.join(dir, 'answer.md'), parsed.value.answer, { mode: 0o600 });
          stage.artifact = { dir, files: ['answer.md'], patchPath: null };
        }
      } catch (err) {
        return await this.failed(run, stage, attempt, { kind: 'unknown', resetAt: null, evidence: err instanceof Error ? err.message : String(err) }, true);
      }
      await spend();
      stage.result = parsed.value;
      stage.state = 'done';
      stage.endedAt = now.toISOString();
      attempt.status = 'done';
      audit(this.home, { event: 'task.done', runId: run.id, actionId: attempt.id, account: attempt.target.accountId, model: attempt.target.modelId }, now);
      // The checkpoint comes first. A crash before it finds the artifact again; after it, only the cleanup is missing.
      saveRun(this.home, run, now);
      if (attempt.workDir && run.base) await closeWorkspace(run.base, attempt.workDir);
      return;
    }
    const failure = withLastMessage({ text: message, status, driver: attempt.target.driver, now }, lastMessage);
    const malformed = failure.kind === 'unknown' && status === 'completed';
    if (malformed) failure.evidence = parsed.why;
    if (failure.kind !== 'quota_exhausted' && failure.kind !== 'auth') await spend();
    await this.failed(run, stage, attempt, failure, malformed);
  }

  private readResult(run: Run, stage: StageState, attempt: Attempt, message: string): { ok: true; value: Record<string, unknown> } | { ok: false; why: string } {
    const root = this.dir(run);
    const file = readInside(root, path.relative(root, attempt.resultPath), 2 * 1024 * 1024);
    const raw = file?.toString('utf8') ?? (message.includes('{') ? message : null);
    if (!raw) return { ok: false, why: 'It did not write the result file.' };
    const parsed = schemaFor(stage.role, run.intake.playbook).safeParse(parseResultFile(raw));
    if (!parsed.success) return { ok: false, why: `The result file did not match the contract: ${parsed.error.issues.slice(0, 3).map((i) => `${i.path.join('.') || 'file'}: ${i.message}`).join('; ')}` };
    const value = parsed.data as Record<string, unknown>;
    if (stage.role === 'judge' && !attempt.labels[String(value.winner)]) return { ok: false, why: `"winner" must be one of ${Object.keys(attempt.labels).join(', ')}.` };
    if (['maker', 'synthesizer', 'repairer'].includes(stage.role) && run.intake.playbook !== 'review' && !this.makesFiles(run, stage) && !value.answer) return { ok: false, why: '"answer" is missing.' };
    return { ok: true, value };
  }

  private async failed(run: Run, stage: StageState, attempt: Attempt, failure: Failure, malformed = false): Promise<void> {
    const now = this.now();
    attempt.status = 'failed';
    attempt.failure = failure;
    stage.state = 'pending';
    audit(this.home, { event: 'task.failed', runId: run.id, actionId: attempt.id, account: attempt.target.accountId, model: attempt.target.modelId, kind: failure.kind, resetAt: failure.resetAt }, now);
    if (attempt.workDir && run.base) await closeWorkspace(run.base, attempt.workDir);
    if (isOver(run)) return;
    const failuresHere = run.attempts.filter((a) => a.stageId === stage.id && a.status === 'failed');
    const sameKind = failuresHere.filter((a) => a.failure?.kind === failure.kind && a.target.accountId === attempt.target.accountId && a.target.modelId === attempt.target.modelId).length;
    const pair = `${attempt.target.accountId}::${attempt.target.modelId}`;
    const who = `${attempt.target.modelLabel} on ${attempt.target.nickname}`;

    if (malformed && sameKind < 2) {
      run.notes.push(`${stage.title}: ${who} gave an unusable result, so it was asked once more.`);
      return;
    }
    if (['rate_limited', 'overloaded', 'timeout'].includes(failure.kind) && sameKind < 2) {
      run.notes.push(`${stage.title}: ${who} was briefly unavailable and was tried once more.`);
      return;
    }
    if (failure.kind === 'model_unavailable') {
      run.blocked.push(pair);
      run.notes.push(`${who} is not available to this account right now.`);
      await this.reroute(run, `${who} is not available.`);
      return;
    }
    if (['quota_exhausted', 'rate_limited', 'overloaded'].includes(failure.kind)) {
      let until = '';
      await updateUsage(this.home, (s) => {
        until = recordLimitHit(s, { poolId: attempt.target.poolId, driver: attempt.target.driver, resetAt: failure.resetAt, reason: failure.evidence, now });
      });
      await this.onLimit(run, stage, attempt.target, until, failure.resetAt !== null);
      return;
    }
    if (failure.kind === 'auth') {
      const account = loadCatalog(this.home)?.accounts.find((a) => a.id === attempt.target.accountId);
      for (const m of account?.models ?? []) run.blocked.push(`${attempt.target.accountId}::${m.id}`);
      await this.stopRun(run, { reason: 'auth', headline: `${attempt.target.nickname} is signed out`, detail: `Sign in to it again in T3 Code, or continue without it. The message was: ${failure.evidence}` });
      return;
    }
    if (failure.kind === 'cancelled') {
      await this.stopRun(run, { reason: 'failure', headline: `${stage.title} was cancelled`, detail: 'Its child task was stopped before it finished.' });
      return;
    }
    run.blocked.push(pair);
    await this.stopRun(run, { reason: 'failure', headline: `${stage.title} failed on ${attempt.target.nickname}`, detail: failure.evidence });
  }

  // --- Limits ---------------------------------------------------------------------

  private approvedAccounts(run: Run, catalog: Catalog): Account[] {
    return catalog.accounts.filter((a) => a.usable && run.approved.includes(a.id));
  }

  private async routeInput(run: Run, accounts: Account[]): Promise<Omit<RouteInput, 'stages'>> {
    const settings = this.settings();
    const { of } = await this.usageReader(accounts);
    return {
      accounts,
      snapshot: await this.snapshot(),
      usageOf: of,
      mode: run.mode ?? 'balanced',
      strategy: run.strategy ?? 'quality',
      maxEffort: settings.maxEffort,
      maxPoolShare: settings.maxPoolShare,
      blocked: new Set(run.blocked),
    };
  }

  /** Choose again for every stage that has not started. Finished and running stages keep their authors. */
  private async planRest(run: Run): Promise<{ route: RouteResult; before: number; after: number; worst: number }> {
    const catalog = loadCatalog(this.home);
    if (!catalog) throw new ProtocolError('The account list is missing. Call conclave_sync_accounts.');
    const input = await this.routeInput(run, this.approvedAccounts(run, catalog));
    const stages = modelStages(run.stages) as StageState[];
    const open = stages.filter((s) => s.state === 'pending');
    const fixed = new Map<string, Candidate>(stages.filter((s) => s.choice && s.state !== 'pending').map((s) => [s.id, s.choice!.chosen]));
    const route = routeCouncil({ ...input, stages, fixed });
    const always = open.filter((s) => s.condition === 'always' || run.attempts.some((a) => a.stageId === s.id));
    const mean = (list: number[]) => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : 0);
    const old = always.map((s) => s.choice?.chosen.utility ?? 0);
    const fresh = always.map((s) => route.choices.get(s.id)?.chosen.utility ?? 0);
    return { route, before: mean(old), after: mean(fresh), worst: Math.max(0, ...always.map((_, i) => old[i]! - fresh[i]!)) };
  }

  private applyRoute(run: Run, route: RouteResult): void {
    for (const s of run.stages) {
      const choice = route.choices.get(s.id);
      if (choice && s.state === 'pending') s.choice = choice;
    }
    run.forecast = route.forecast;
  }

  private async reroute(run: Run, headline: string): Promise<void> {
    const plan = await this.planRest(run);
    if (plan.route.unroutable.length === 0) this.applyRoute(run, plan.route);
    else await this.stopRun(run, { reason: 'unroutable', headline, detail: 'No other approved account can take over.' });
  }

  private async onLimit(run: Run, stage: StageState, target: Candidate, until: string, known: boolean): Promise<void> {
    const what = `${target.nickname}${hasSeparatePools(target.driver) ? ` (${poolLabel(target.driver, target.poolId.split('::').at(-1)!)})` : ''}`;
    const catalog = loadCatalog(this.home)!;
    const input = await this.routeInput(run, this.approvedAccounts(run, catalog));
    const spares = swapsFor(target, input).filter((a) => run.autoSwap || this.settings().hotSpares.includes(a.id));
    if (spares[0]) {
      this.swapTo(run, target, spares[0]);
      run.notes.push(`${what} reached its limit. ${spares[0].nickname} took over with the same model, as you ${run.autoSwap ? 'chose' : 'set up'}.`);
      return;
    }
    const plan = await this.planRest(run);
    const { before, after } = plan;
    if (run.strategy === 'spread' && plan.route.unroutable.length === 0 && plan.worst <= QUALITY_FLOOR[run.mode ?? 'balanced']) {
      this.applyRoute(run, plan.route);
      run.notes.push(`${what} reached its limit. The remaining stages moved to other approved accounts within the quality floor.`);
      return;
    }
    await this.stopRun(run, {
      reason: 'limit',
      headline: `${what} reached its limit`,
      detail: `It was working on "${stage.title}". Finished stages are saved and will not be run again.`,
      poolId: target.poolId,
      resumeAt: until,
      resumeKnown: known,
      before,
      after: plan.route.unroutable.length === 0 ? after : null,
    });
  }

  /** Move every open stage of a benched pool to the same model on another account. */
  private swapTo(run: Run, from: Candidate, to: Account): void {
    const model = to.models.find((m) => m.id === from.modelId)!;
    for (const s of run.stages) {
      if (s.state !== 'pending' || !s.choice || s.choice.chosen.accountId !== from.accountId) continue;
      const other = to.models.find((m) => m.id === s.choice!.chosen.modelId);
      if (!other || poolIdOf(from.accountId, other.poolKey) !== from.poolId) continue;
      s.choice = { ...s.choice, chosen: { ...s.choice.chosen, accountId: to.id, nickname: to.nickname, poolId: poolIdOf(to.id, model.poolKey) } };
    }
  }

  private async stopRun(run: Run, info: Pick<StopInfo, 'reason' | 'headline' | 'detail'> & Partial<StopInfo>): Promise<void> {
    if (isOver(run)) return;
    run.stop = { poolId: null, resumeAt: null, resumeKnown: false, before: null, after: null, ...info };
    run.status = 'stopped';
    run.ask = null;
    audit(this.home, { event: 'run.stopped', runId: run.id, reason: info.reason, poolId: run.stop.poolId, resumeAt: run.stop.resumeAt }, this.now());
  }

  // --- The loop -------------------------------------------------------------------

  private dir(run: Run, ...parts: string[]): string {
    return path.join(runDir(this.home, run.id), ...parts);
  }

  private makesFiles(run: Run, stage: StageState): boolean {
    return run.intake.producesFiles && ['maker', 'synthesizer', 'repairer'].includes(stage.role);
  }

  private base<T extends object>(run: Run, card: Card | undefined, rest: T) {
    return { runId: run.id, protocol: PROTOCOL_VERSION, ...(card ? { card } : {}), ...rest };
  }

  private async card(run: Run, kind: CardKind): Promise<Card> {
    run.cardCount++;
    const catalog = loadCatalog(this.home);
    const accounts = catalog?.accounts ?? [];
    const { of, probe } = await this.usageReader(accounts);
    return writeCard({ kind, run, accounts, usageOf: of, usageNote: probe.reason, measured: probe.available, now: this.now(), file: this.dir(run, 'cards', `${String(run.cardCount).padStart(2, '0')}-${kind}.html`) });
  }

  private async once(run: Run, kind: CardKind): Promise<Card | undefined> {
    if (run.shownCards.includes(kind)) return undefined;
    run.shownCards.push(kind);
    return this.card(run, kind);
  }

  private async advance(run: Run): Promise<Action> {
    try {
      const action = await this.step(run);
      saveRun(this.home, run, this.now());
      return action;
    } catch (err) {
      saveRun(this.home, run, this.now());
      throw err;
    }
  }

  private async step(run: Run): Promise<Action> {
    if (run.status === 'setup') {
      const action = await this.setup(run);
      if (action) return action;
    }
    for (let guard = 0; guard < 60; guard++) {
      if (isOver(run)) return this.finalAction(run);
      if (run.ask) return this.askAction(run);
      if (run.status === 'stopped') {
        const waiting = this.waitAction(run);
        if (waiting) return waiting;
        await this.askAfterStop(run);
        return this.askAction(run, await this.card(run, 'stop'));
      }
      if (run.status === 'waiting') return this.pauseAction(run);
      const action = await this.work(run);
      if (action) return action;
    }
    throw new Error('Conclave could not decide on a next step. Please report this with the run ID.');
  }

  // --- Setup ----------------------------------------------------------------------

  private async setup(run: Run): Promise<Action | null> {
    const catalog = this.catalogFor();
    if (!catalog) {
      return this.base(run, undefined, {
        type: 'sync' as const,
        do: `Call T3's orchestrator_capabilities tool, then call conclave_sync_accounts with runId "${run.id}" and its result unchanged. That returns the next action.`,
      });
    }
    const usable = catalog.accounts.filter((a) => a.usable);
    if (usable.length === 0) {
      run.status = 'failed';
      run.notes.push('T3 Code reports no account that can run child tasks. Enable a provider in T3 Settings, then try again.');
      return null;
    }
    if (run.ask) return this.askAction(run);
    const prefs = loadPreferences(this.home);
    if (run.approved.length === 0) {
      const saved = run.chooseAccounts ? null : findSavedChoice(prefs, run, catalog);
      if (saved) {
        run.approved = saved.accounts;
        run.approvalSource = { chat: 'remembered for this chat', project: 'remembered for this project', everywhere: 'remembered everywhere' }[saved.scope];
        run.modeChoice ??= saved.mode;
        run.strategy ??= saved.strategy;
      } else {
        await this.askSetup(run, usable);
        return this.askAction(run, await this.once(run, 'setup'));
      }
    }
    await this.makePlan(run, catalog);
    if (run.status !== 'setup') return null;
    if (run.planOnly) {
      run.status = 'done';
      run.final = { trust: 'unverified', stageId: null, headline: 'Plan only. No child task was started.', answerPath: null, deliveredTo: null, patchPath: null, openFindings: [], partial: false };
      return null;
    }
    const confirm = prefs.settings.confirmPlan;
    if (!run.confirmed && (confirm === 'always' || (confirm === 'max' && run.mode === 'max'))) {
      const planned = modelStages(run.stages);
      const sure = planned.filter((s) => s.condition === 'always').length;
      this.setAsk(run, 'confirm', [
        {
          id: 'confirm',
          header: 'Plan',
          question: `Start this ${run.mode} plan? It uses ${sure} child tasks, or up to ${Math.min(run.budget, planned.length)} if repairs are needed.`,
          multiSelect: false,
          options: [
            { label: 'Start', description: 'Run the plan shown above.', value: 'start' },
            ...(run.mode === 'eco' ? [] : [{ label: 'Use a smaller mode', description: run.mode === 'max' ? 'Balanced: one draft, a blind critic and a repair.' : 'Eco: one draft and local checks.', value: 'smaller' }]),
            { label: 'Cancel', description: 'Nothing has been spent.', value: 'cancel' },
          ],
        },
      ]);
      return this.askAction(run, await this.card(run, 'plan'));
    }
    run.status = 'running';
    return null;
  }

  private setAsk(run: Run, purpose: NonNullable<Run['ask']>['purpose'], questions: Array<Omit<Question, 'options'> & { options: Array<{ label: string; description: string; value: string }> }>): void {
    run.askCount++;
    run.ask = {
      id: `ask.${run.askCount}`,
      purpose,
      questions: questions.map((q) => ({ ...q, options: q.options.map(({ label, description }) => ({ label, description })) })),
      values: Object.fromEntries(questions.map((q) => [q.id, Object.fromEntries(q.options.map((o) => [o.label, o.value]))])),
    };
  }

  private async askSetup(run: Run, usable: Account[]): Promise<void> {
    const { of } = await this.usageReader(usable);
    const describe = (a: Account) => {
      const labs = [...new Set(a.models.map((m) => m.lab))].filter((l) => l !== 'Unknown');
      const pools = [...new Map(a.models.map((m) => [m.poolKey, of(a, m)])).values()];
      const cooling = pools.find((p) => p.cooldownUntil);
      const fullest = [...pools].sort((x, y) => y.used - x.used)[0];
      const usage = cooling
        ? `at its limit until about ${clockText(cooling.cooldownUntil!)}`
        : fullest && (fullest.source === 'measured' || fullest.used > 0)
          ? `${pct(fullest.used)} used (${fullest.source})`
          : 'no usage seen yet (estimated)';
      return `${labs.join(', ') || 'Unknown lab'}; ${usage}`;
    };
    const groups = usable.length <= 4 ? [usable] : chunkEvenly(usable, 3);
    const lonely = groups.length > 1 || usable.length === 1;
    const all = [
      ...groups.map((group, i) => ({
        id: `accounts_${i + 1}`,
        header: groups.length > 1 ? `Accounts ${i + 1}/${groups.length}` : 'Accounts',
        question: groups.length > 1 ? `Which accounts may this run use? (${i + 1} of ${groups.length})` : 'Which accounts may this run use?',
        multiSelect: true,
        options: [...group.map((a) => ({ label: a.nickname, description: describe(a), value: a.id })), ...(lonely ? [{ label: NONE, description: 'Conclave will not touch the accounts listed here.', value: '' }] : [])],
      })),
      ...(run.modeChoice
        ? []
        : [
            {
              id: 'mode',
              header: 'Mode',
              question: 'How thorough should the council be?',
              multiSelect: false,
              options: [
                { label: 'Balanced (Recommended)', description: 'Draft, local checks, a blind critic, and a repair if needed. 2 to 3 child tasks.', value: 'balanced' },
                { label: 'Eco', description: 'One draft and local checks. A repair only if a check fails. 1 to 2 child tasks.', value: 'eco' },
                { label: 'Max', description: 'Plan, competing drafts, two judges, synthesis and an audit. 7 to 10 child tasks.', value: 'max' },
                { label: 'Auto', description: 'Pick from the request and how much room your accounts have.', value: 'auto' },
              ],
            },
          ]),
      ...(run.strategy || usable.length === 1
        ? []
        : [
            {
              id: 'strategy',
              header: 'Usage',
              question: 'How should it spend your accounts?',
              multiSelect: false,
              options: [
                { label: 'Best model first', description: 'Highest expected quality. Stops and asks if an account hits its limit.', value: 'quality' },
                { label: 'Spread evenly', description: 'Keeps accounts at similar levels, within a small quality margin.', value: 'spread' },
              ],
            },
          ]),
      {
        id: 'remember',
        header: 'Remember',
        question: 'Remember these choices?',
        multiSelect: false,
        options: [
          { label: 'Ask every time', description: 'Only this run.', value: 'ask' },
          ...(run.threadId ? [{ label: 'This chat', description: 'Until you change it with /conclave accounts.', value: 'chat' }] : []),
          ...(run.projectDir ? [{ label: 'This project', description: 'For every chat in this folder.', value: 'project' }] : []),
          { label: 'Everywhere', description: 'New accounts are still never added on their own.', value: 'everywhere' },
        ],
      },
    ];
    run.chooseAccounts = true;
    const open = all.filter((q) => !(q.id in run.setupAnswers));
    this.setAsk(run, 'setup', open.slice(0, 4));
  }

  private async acceptAnswers(run: Run, result: unknown): Promise<void> {
    const ask = run.ask!;
    let raw: unknown = result;
    if (typeof raw === 'string') {
      try {
        raw = JSON.parse(raw);
      } catch {
        raw = ask.questions.length === 1 ? { [ask.questions[0]!.id]: raw } : null;
      }
    }
    if (typeof raw !== 'object' || raw === null) throw new ProtocolError('Pass the answers as an object: question id to the chosen labels.');
    const box = raw as Record<string, unknown>;
    const given = (typeof box.answers === 'object' && box.answers !== null ? box.answers : box) as Record<string, unknown>;
    const chosen: Record<string, string[]> = {};
    for (const q of ask.questions) {
      const answer = given[q.id] ?? given[q.question] ?? given[q.header];
      const parts = (Array.isArray(answer) ? answer : answer === undefined || answer === null ? [] : [answer]).map(String);
      const values = ask.values[q.id]!;
      const labels = Object.keys(values);
      const picked: string[] = [];
      for (const part of parts) {
        // Some hosts join several choices into one string. Longest labels first, so "Work (2)" is not read as "Work".
        let text = part.trim();
        const exact = labels.find((l) => l === text) ?? labels.find((l) => l.toLowerCase() === text.toLowerCase());
        if (exact) {
          picked.push(values[exact]!);
          continue;
        }
        if (/^\s*\d+(?:\s*[, ]\s*\d+)*\s*$/.test(text)) {
          for (const n of text.match(/\d+/g)!) if (labels[Number(n) - 1]) picked.push(values[labels[Number(n) - 1]!]!);
          continue;
        }
        if (/^\s*(?:cancel|stop|abort)\b/i.test(text)) {
          run.ask = null;
          this.cancelInFlight(run);
          run.status = 'cancelled';
          await this.finish(run);
          return;
        }
        for (const l of [...labels].sort((a, b) => b.length - a.length)) {
          const at = text.toLowerCase().split(/\s*[,;\n]\s*/).indexOf(l.toLowerCase());
          if (at < 0) continue;
          picked.push(values[l]!);
          text = text.split(/\s*[,;\n]\s*/).filter((_, i) => i !== at).join(', ');
        }
        // Anything left is not one of the choices. For accounts that must never pass silently.
        if (text && picked.length === 0) throw new ProtocolError(`"${part.slice(0, 80)}" is not one of the choices for "${q.question}". Ask again and pass the exact labels: ${labels.join(' | ')}`);
      }
      if (picked.length === 0 && !q.id.startsWith('accounts_')) throw new ProtocolError(`There is no answer for "${q.question}".`);
      chosen[q.id] = q.multiSelect ? [...new Set(picked)].filter(Boolean) : picked.slice(0, 1);
    }
    run.ask = null;
    audit(this.home, { event: 'user.answered', runId: run.id, purpose: ask.purpose, answers: chosen }, this.now());

    if (ask.purpose === 'setup') return this.acceptSetup(run, chosen);
    if (ask.purpose === 'confirm') {
      const v = chosen.confirm?.[0];
      if (v === 'cancel') {
        run.status = 'cancelled';
        run.notes.push('Cancelled before any child task was started.');
      } else {
        run.confirmed = true;
        if (v === 'smaller') {
          run.modeChoice = run.mode === 'max' ? 'balanced' : 'eco';
          run.stages = [];
        }
      }
      return;
    }
    if (ask.purpose === 'deliver') {
      run.applyChoice = chosen.deliver?.[0] === 'apply' ? 'apply' : 'leave';
      return;
    }
    await this.acceptStopChoice(run, chosen.next?.[0] ?? 'cancel');
  }

  private acceptSetup(run: Run, chosen: Record<string, string[]>): void {
    Object.assign(run.setupAnswers, chosen);
    const mode = chosen.mode?.[0];
    if (mode) run.modeChoice = mode as ModeChoice;
    if (chosen.strategy?.[0]) run.strategy = chosen.strategy[0] as Strategy;
    // `remember` is always the last question, so its answer means the set is complete.
    const remember = run.setupAnswers.remember?.[0] as Remember | undefined;
    if (!remember) return;
    const accounts = Object.entries(run.setupAnswers).filter(([k]) => k.startsWith('accounts_')).flatMap(([, v]) => v);
    if (accounts.length === 0) {
      run.status = 'cancelled';
      run.notes.push('No account was approved, so nothing was run.');
      return;
    }
    run.approved = accounts;
    run.approvalSource = 'chosen for this run';
    run.strategy ??= 'quality';
    const prefs = loadPreferences(this.home);
    if (rememberChoice(prefs, remember, run, { accounts, mode: run.modeChoice ?? 'balanced', strategy: run.strategy }, this.now())) savePreferences(prefs, this.home);
  }

  // --- Planning -------------------------------------------------------------------

  private async makePlan(run: Run, catalog: Catalog): Promise<void> {
    if (run.stages.length > 0) return;
    const accounts = this.approvedAccounts(run, catalog);
    run.strategy ??= 'quality';
    const input = await this.routeInput(run, accounts);
    const shares = accounts.flatMap((a) => a.models.map((m) => input.usageOf(a, m))).filter((p) => !p.cooldownUntil).map((p) => 1 - p.used);
    const headroom = shares.length ? Math.max(...shares) : 0;
    const { mode, why } = resolveMode(run.modeChoice ?? 'balanced', run.intake, headroom);
    run.mode = mode;
    run.modeWhy = why;
    const probe = await this.usageProbe(accounts);
    run.usageNote = probe.reason;
    run.radar = input.snapshot ? { generatedAt: input.snapshot.createdAt, sources: input.snapshot.sources.filter((x) => x.status === 'ok' || x.status === 'not_modified').length } : null;

    let stages = buildPlan(run.intake, mode, { drafts: 3 });
    let route = routeCouncil({ ...input, mode, stages: modelStages(stages) });
    if (mode === 'max' && run.intake.playbook !== 'review') {
      // A third voice only helps when it is nearly as good as the first.
      const best = Math.max(...['draft_a', 'draft_b', 'draft_c'].map((d) => route.choices.get(d)?.chosen.utility ?? -Infinity));
      const near = (d: string) => best - (route.choices.get(d)?.chosen.utility ?? -Infinity) <= EXTRA_DRAFT_LIMIT;
      const drafts = near('draft_c') && near('draft_b') && route.choices.get('draft_c')?.independence !== 'fresh-context' && run.budget >= 10 ? 3 : 2;
      stages = buildPlan(run.intake, mode, { drafts });
      if (!near('draft_b')) for (const s of stages) if (s.id === 'draft_b') s.independentOf = [];
      route = routeCouncil({ ...input, mode, stages: modelStages(stages) });
    }
    const sure = modelStages(stages).filter((s) => s.condition === 'always').length;
    if (sure > run.budget && mode !== 'eco') {
      run.notes.push(`${mode} needs ${sure} child tasks and this run may use ${run.budget}, so a smaller mode was used.`);
      run.modeChoice = mode === 'max' ? 'balanced' : 'eco';
      return this.makePlan(run, catalog);
    }
    run.stages = stages.map((s) => ({ ...s, state: 'pending', choice: null, result: null, artifact: null, checks: [], worker: null, startedAt: null, endedAt: null }));
    this.applyRoute(run, route);
    if (route.unroutable.length > 0) {
      const usage = loadUsage(this.home);
      const cooling = accounts.flatMap((a) => a.models.map((m) => activeCooldown(usage, poolIdOf(a.id, m.poolKey), this.now()))).filter((c) => c !== null).sort((a, b) => a.until.localeCompare(b.until))[0];
      await this.stopRun(run, {
        reason: cooling ? 'limit' : 'unroutable',
        headline: 'The approved accounts have no room right now',
        detail: 'Every approved account is at its limit or above the share you allow.',
        resumeAt: cooling?.until ?? null,
        resumeKnown: cooling?.known ?? false,
      });
    }
  }

  // --- Work -----------------------------------------------------------------------

  private async work(run: Run): Promise<Action | null> {
    const settled = (id: string) => ['done', 'skipped'].includes(stageOf(run, id)?.state ?? 'done');
    let localBusy = false;
    const ready: StageState[] = [];
    for (const s of run.stages) {
      if (s.state === 'running' && s.role === 'verify') {
        if (!this.workerAlive(run, s)) this.launchChecks(run, s);
        localBusy = true;
        continue;
      }
      if (s.state !== 'pending' || !s.dependsOn.every(settled)) continue;
      if (s.condition === 'if-needed' && !this.needed(run, s)) {
        s.state = 'skipped';
        return null;
      }
      if (s.role === 'verify') {
        this.launchChecks(run, s);
        localBusy = true;
        continue;
      }
      ready.push(s);
    }
    const fresh: Attempt[] = [];
    for (const s of ready) {
      if (tasksUsed(run) >= run.budget) {
        if (s.condition === 'if-needed') {
          s.state = 'skipped';
          run.notes.push(`${s.title} was skipped: this run may use ${run.budget} child tasks.`);
          return null;
        }
        if (inFlight(run).length > 0) break;
        await this.stopRun(run, { reason: 'budget', headline: `The run used its ${run.budget} child tasks`, detail: 'Finished stages are saved. You can allow more, or finish with what is done.' });
        return null;
      }
      const attempt = await this.issue(run, s);
      if (attempt) fresh.push(attempt);
      if (run.status !== 'running') return null;
    }
    const unstarted = [...new Set([...fresh, ...inFlight(run).filter((a) => a.status === 'issued' && !a.taskId)])];
    if (unstarted.length > 0) {
      const card = (await this.once(run, 'plan')) ?? (tasksUsed(run) >= 5 && !run.shownCards.includes('progress') ? await this.once(run, 'progress') : undefined);
      return this.delegateAction(run, unstarted, card);
    }
    const waiting = this.waitAction(run);
    if (waiting) return waiting;
    if (localBusy) {
      return this.base(run, undefined, { type: 'continue' as const, do: `Local checks are running on this machine. They cost no usage. Call conclave_next with runId "${run.id}" again.` });
    }
    if (run.stages.every((s) => s.state === 'done' || s.state === 'skipped')) await this.finish(run);
    return null;
  }

  private delegateAction(run: Run, attempts: Attempt[], card?: Card): Action {
    return this.base(run, card, {
      type: 'delegate' as const,
      do: `${attempts.some((a) => run.attempts.indexOf(a) === 0) ? 'If you have not called orchestrator_capabilities in this chat, call it once first; T3 requires that. ' : ''}Call delegate_task ${attempts.length === 1 ? 'once' : `${attempts.length} times`} with exactly these arguments. Then call conclave_report with runId "${run.id}" and, per task, its actionId and the unchanged result.`,
      tasks: attempts.map((a) => ({ actionId: a.id, arguments: this.delegateArgs(run, a) })),
    });
  }

  private delegateArgs(run: Run, a: Attempt): DelegateArgs {
    const stage = stageOf(run, a.stageId)!;
    // Last gate before anything leaves: an unapproved account cannot get past here.
    if (!run.approved.includes(a.target.accountId)) {
      audit(this.home, { event: 'allowlist.blocked', runId: run.id, account: a.target.accountId }, this.now());
      throw new ProtocolError('Conclave refused to use an account you did not approve.');
    }
    const roles: Record<string, string> = { critic: 'review', judge: 'review', reviewer: 'review', architect: 'general' };
    return {
      task: pointerTask(a.briefPath, a.resultPath),
      title: `Council: ${stage.title}`,
      mode: 'async',
      role: roles[stage.role] ?? (run.intake.producesFiles ? 'implementation' : 'general'),
      interactionMode: 'default',
      clientRequestId: a.clientRequestId,
      target: { providerInstanceId: a.target.accountId, model: a.target.modelId, options: a.target.options },
    };
  }

  private waitAction(run: Run): Action | null {
    const open = inFlight(run).filter((a) => a.taskId);
    if (open.length === 0) return null;
    const stuck = open.find((a) => a.attention);
    const hint = stuck
      ? ` "${stageOf(run, stuck.stageId)!.title}" is waiting for ${stuck.attention === 'approval' ? 'the user to approve something in its child thread' : 'an answer; tell it to decide by itself'}.`
      : '';
    return this.base(run, undefined, {
      type: 'wait' as const,
      do: `Say at most one short line, then end your turn. T3 wakes you when a child finishes. Then call task_status with its taskId and pass the unchanged result to conclave_report with runId "${run.id}" and its actionId.${hint}`,
      tasks: open.map((a) => ({ actionId: a.id, taskId: a.taskId, title: stageOf(run, a.stageId)!.title })),
    });
  }

  /** Whether a conditional stage has anything to do. */
  private needed(run: Run, s: StageState): boolean {
    const subject = stageOf(run, s.subject);
    if (s.role === 'verify') {
      if (s.id === 'verify_critic') {
        const critic = this.critique(run);
        return Boolean(critic) && ((run.intake.isWebApp && critic!.acceptance.length > 0) || run.intake.playbook === 'math');
      }
      return subject?.state === 'done';
    }
    if (!subject || subject.state !== 'done') return false;
    const failing = checksFor(run, subject.id).some((c) => c.status === 'failed');
    if (s.id === 'repair_2') return failing;
    return failing || this.seriousFindings(run).length > 0;
  }

  private critique(run: Run): CriticResult | null {
    return (run.stages.find((s) => s.role === 'critic' && s.state === 'done')?.result as CriticResult | undefined) ?? null;
  }
  private seriousFindings(run: Run): Finding[] {
    const c = this.critique(run);
    return c?.verdict === 'revise' ? c.findings.filter((f) => f.severity !== 'low') : [];
  }

  private async issue(run: Run, stage: StageState): Promise<Attempt | null> {
    const now = this.now();
    let target = stage.choice?.chosen;
    const usable = (c: Candidate | undefined) => c && !run.blocked.includes(`${c.accountId}::${c.modelId}`) && run.approved.includes(c.accountId);
    if (!usable(target)) {
      await this.reroute(run, `No account is left for "${stage.title}"`);
      if (run.status !== 'running') return null;
      target = stage.choice?.chosen;
      if (!usable(target)) {
        await this.stopRun(run, { reason: 'unroutable', headline: `No account is left for "${stage.title}"`, detail: 'Finished stages are saved.' });
        return null;
      }
    }
    // Another run may have hit this pool's limit since the plan was made.
    const cooling = activeCooldown(loadUsage(this.home), target!.poolId, now);
    if (cooling) {
      await this.onLimit(run, stage, target!, cooling.until, cooling.known);
      if (run.status !== 'running') return null;
      target = stage.choice!.chosen;
    }
    if (!(await this.stillAllowed(run, target!))) {
      const before = `${target!.accountId}::${target!.modelId}`;
      await this.reroute(run, `${target!.nickname} is above the share you allow`);
      if (run.status !== 'running') return null;
      target = stage.choice!.chosen;
      if (before === `${target.accountId}::${target.modelId}`) {
        await this.stopRun(run, { reason: 'unroutable', headline: `No account is left for "${stage.title}"`, detail: 'Finished stages are saved.' });
        return null;
      }
    }
    const n = run.attempts.filter((a) => a.stageId === stage.id).length + 1;
    const id = `${stage.id}.${n}`;
    const resultPath = this.dir(run, 'results', id, 'result.json');
    ensureDir(path.dirname(resultPath));

    run.base ??= await this.openBase(run);
    const seed = this.seedFor(run, stage);
    const reads = run.intake.changesProject && run.base.kind !== 'empty';
    let workDir: string | null = null;
    if (this.makesFiles(run, stage) || reads) {
      workDir = this.dir(run, 'work', id);
      await openWorkspace(run.base, workDir, this.makesFiles(run, stage) || stage.role === 'critic' ? seed : null);
    }
    const { inputs, labels } = this.inputsFor(run, stage);
    const architect = stageOf(run, 'architect')?.result as ArchitectResult | null | undefined;
    const last = run.attempts.filter((a) => a.stageId === stage.id && a.status === 'failed').at(-1);
    const judged = stage.role === 'judge' ? [] : this.checkLines(run, stage.subject ?? (stage.role === 'synthesizer' ? this.winner(run) : null));
    const brief = compileBrief({
      role: stage.role,
      playbook: run.intake.playbook,
      prompt: run.prompt,
      isWebApp: run.intake.isWebApp && !run.intake.changesProject,
      resultPath,
      workDir,
      writes: this.makesFiles(run, stage),
      hasProject: reads,
      spec: architect?.spec ?? null,
      inputs,
      checks: judged,
      findings: stage.id === 'repair' ? this.seriousFindings(run) : [],
      borrow: stage.role === 'synthesizer' ? this.borrowed(run) : [],
      retryNote: last?.failure && last.failure.kind === 'unknown' ? last.failure.evidence : null,
    });
    const briefPath = this.dir(run, 'briefs', `${id}.md`);
    writeFileAtomic(briefPath, brief);
    const attempt: Attempt = {
      id,
      stageId: stage.id,
      n,
      target: target!,
      clientRequestId: `conclave:${run.id}:${stage.id}:${n}`,
      status: 'issued',
      taskId: null,
      childThreadId: null,
      briefPath,
      resultPath,
      workDir,
      labels,
      issuedAt: now.toISOString(),
      endedAt: null,
      failure: null,
      executedModel: null,
      attention: null,
    };
    run.attempts.push(attempt);
    stage.state = 'running';
    stage.startedAt ??= now.toISOString();
    audit(this.home, { event: 'task.issued', runId: run.id, actionId: id, account: target!.accountId, model: target!.modelId, options: target!.options, briefSha256: sha256Hex(brief) }, now);
    return attempt;
  }

  /** The plan may be hours old: check the account, the effort cap and the pool share again. */
  private async stillAllowed(run: Run, c: Candidate): Promise<boolean> {
    const accounts = this.approvedAccounts(run, loadCatalog(this.home)!).filter((a) => a.id === c.accountId);
    const input = await this.routeInput(run, accounts);
    const need = { id: 'check', role: 'maker', effort: 'max', weights: {} } as unknown as RouteInput['stages'][number];
    return candidatesFor(need, { ...input, stages: [need] }).some((x) => x.modelId === c.modelId);
  }

  private async openBase(run: Run): Promise<Base> {
    if (!run.projectDir || !run.intake.changesProject) return { kind: 'empty', repoDir: null, commit: null };
    try {
      return await captureBase(run.projectDir, this.dir(run));
    } catch (err) {
      throw new ProtocolError(`Conclave could not copy the project: ${err instanceof Error ? err.message : err}`);
    }
  }

  private seedFor(run: Run, stage: StageState): Artifact | null {
    if (stage.role === 'synthesizer') return stageOf(run, this.winner(run))?.artifact ?? null;
    return stageOf(run, stage.subject)?.artifact ?? null;
  }

  private checkLines(run: Run, stageId: string | null): string[] {
    return stageId ? checksFor(run, stageId).map((c) => `- ${c.status.toUpperCase()} ${c.name}: ${c.summary}`) : [];
  }

  private describeWork(run: Run, stage: StageState, name: string, blind = false): { name: string; path?: string; text?: string } {
    const a = stage.artifact;
    if (!a) return { name, text: JSON.stringify(stage.result ?? {}, null, 2).slice(0, 60_000) };
    if (a.patchPath) return { name: `${name} (a patch; the changed files are next to it in "files")`, path: a.patchPath };
    // The critic of a maths answer solves it first, so the work is a file to open later and not text in the brief.
    if (a.files.length === 1 && a.files[0] === 'answer.md' && blind) return { name: `${name} (open it only after you have solved the problem yourself)`, path: path.join(a.dir, 'answer.md') };
    if (a.files.length === 1 && a.files[0] === 'answer.md') {
      const cites = (stage.result as MakerResult | null)?.citations ?? [];
      return { name, text: `${fs.readFileSync(path.join(a.dir, 'answer.md'), 'utf8')}${cites.length ? `\n\nSources:\n${cites.map((c) => `- ${c.url}: "${c.quote}" (for: ${c.claim})`).join('\n')}` : ''}` };
    }
    return { name, path: a.dir };
  }

  private inputsFor(run: Run, stage: StageState): { inputs: Array<{ name: string; path?: string; text?: string }>; labels: Record<string, string> } {
    const labels: Record<string, string> = {};
    if (stage.role === 'judge') {
      const drafts = run.stages.filter((s) => s.role === 'maker' && s.state === 'done').map((s) => s.id);
      // A per-run shuffle, reversed for the second judge, so position cannot decide.
      const order = drafts.sort((a, b) => sha256Hex(run.id + a).localeCompare(sha256Hex(run.id + b)));
      if (stage.id === 'judge_b') order.reverse();
      order.forEach((id, i) => (labels['ABC'[i]!] = id));
      return {
        labels,
        inputs: Object.entries(labels).flatMap(([letter, id]) => [
          this.describeWork(run, stageOf(run, id)!, `Candidate ${letter}`),
          { name: `Check results for candidate ${letter}`, text: this.checkLines(run, id).join('\n') || 'No automatic checks apply.' },
        ]),
      };
    }
    if (stage.role === 'synthesizer') {
      if (run.intake.playbook === 'review') {
        const reviews = run.stages.filter((s) => s.role === 'reviewer' && s.state === 'done');
        return { labels, inputs: reviews.map((s, i) => ({ name: `Review ${i + 1}`, text: JSON.stringify(s.result, null, 2) })) };
      }
      const best = this.winner(run);
      const others = run.stages.filter((s) => s.role === 'maker' && s.state === 'done' && s.id !== best);
      const inputs = others.map((s, i) => this.describeWork(run, s, `Other candidate ${i + 1}`));
      const own = stageOf(run, best);
      return { labels, inputs: own && !run.intake.producesFiles ? [this.describeWork(run, own, 'Strongest candidate'), ...inputs] : inputs };
    }
    const subject = stageOf(run, stage.subject);
    if (!subject) return { labels, inputs: [] };
    if (stage.role === 'repairer') return { labels, inputs: run.intake.producesFiles ? [] : [this.describeWork(run, subject, 'Current work')] };
    return { labels, inputs: [this.describeWork(run, subject, 'The work to judge', stage.role === 'critic' && run.intake.playbook === 'math')] };
  }

  /** Both judges' scores, with failed checks as the tie-break. Not a vote count: two judges tie too easily. */
  winner(run: Run): string {
    const drafts = run.stages.filter((s) => s.role === 'maker' && s.state === 'done').map((s) => s.id);
    const total = new Map(drafts.map((d) => [d, 0]));
    for (const judge of run.stages.filter((s) => s.role === 'judge' && s.state === 'done')) {
      const r = judge.result as unknown as JudgeResult;
      const labels = run.attempts.find((a) => a.stageId === judge.id && a.status === 'done')?.labels ?? {};
      const scores = Object.entries(labels).map(([l, id]) => [id, r.scores[l] ?? (l === r.winner ? 7 : 5)] as const);
      const mean = scores.reduce((s, [, v]) => s + v, 0) / Math.max(1, scores.length);
      for (const [id, v] of scores) total.set(id, (total.get(id) ?? 0) + (v - mean) + (labels[r.winner] === id ? 1 : 0));
    }
    const failed = (id: string) => checksFor(run, id).filter((c) => c.status === 'failed').length;
    return [...drafts].sort((a, b) => {
      const d = total.get(b)! - total.get(a)!;
      return Math.abs(d) > 1 ? d : failed(a) - failed(b) || d || a.localeCompare(b);
    })[0]!;
  }

  private borrowed(run: Run): string[] {
    return [...new Set(run.stages.filter((s) => s.role === 'judge' && s.state === 'done').flatMap((s) => (s.result as unknown as JudgeResult).borrow))].slice(0, 12);
  }

  // --- Local checks ---------------------------------------------------------------

  private workerAlive(run: Run, s: StageState): boolean {
    if (!s.worker) return false;
    if (s.worker.pid === process.pid) return running.has(`${run.id}/${s.id}`);
    if (this.now().getTime() - Date.parse(s.worker.startedAt) > 15 * 60_000) return false;
    try {
      process.kill(s.worker.pid, 0);
      return true;
    } catch {
      return false;
    }
  }

  private launchChecks(run: Run, stage: StageState): void {
    const key = `${run.id}/${stage.id}`;
    stage.state = 'running';
    stage.worker = { pid: process.pid, startedAt: this.now().toISOString() };
    stage.startedAt ??= this.now().toISOString();
    const frozen = structuredClone(run);
    const work = (this.opts.verifyStage ?? ((r, s) => this.verify(r, s)))(frozen, stageOf(frozen, stage.id)!)
      .catch((err): Check[] => [{ id: 'runner', name: 'Local checks', status: 'skipped', summary: `They could not run: ${err instanceof Error ? err.message.slice(0, 300) : err}`, basis: 'tool', artifacts: [] }])
      .then((checks) =>
        withRun(this.home, run.id, async () => {
          const now = loadRun(this.home, run.id);
          const s = stageOf(now, stage.id);
          if (!s || s.state !== 'running') return;
          s.checks = checks;
          s.state = 'done';
          s.worker = null;
          s.endedAt = this.now().toISOString();
          saveRun(this.home, now, this.now());
        }),
      )
      .catch(() => undefined)
      .finally(() => running.delete(key));
    running.set(key, work);
  }

  private async verify(run: Run, stage: StageState): Promise<Check[]> {
    const subject = stageOf(run, stage.subject)!;
    const result = subject.result as (MakerResult & ReviewResult) | null;
    const settings = this.settings();
    const options = { allowUncontained: settings.allowUncontained, nodeModules: run.projectDir && fs.existsSync(path.join(run.projectDir, 'node_modules')) ? path.join(run.projectDir, 'node_modules') : null };
    const { playbook } = run.intake;
    if (playbook === 'review') return [verifyFindings(result?.findings ?? [], run.projectDir).check];
    if (playbook === 'research') return [await verifyCitations(result?.citations ?? [], { enabled: settings.checkCitations })];
    if (playbook === 'math') {
      const attempt = run.attempts.find((a) => a.stageId === subject.id && a.status === 'done');
      const critic = this.critique(run);
      const checks = [await runMathCheck(attempt ? path.join(path.dirname(attempt.resultPath), 'check.mjs') : '', options)];
      if (critic) checks.push(compareAnswers(result?.finalAnswer, critic.independentAnswer));
      return checks;
    }
    if (!run.intake.producesFiles || !subject.artifact) return [];

    const scratch = this.dir(run, 'check', stage.id);
    fs.rmSync(scratch, { recursive: true, force: true });
    try {
      if (run.base && run.base.kind !== 'empty') {
        const changedDir = path.join(scratch, 'changed');
        const baseDir = path.join(scratch, 'base');
        await openWorkspace(run.base, changedDir, subject.artifact);
        await openWorkspace(run.base, baseDir, null);
        try {
          return await verifyChange({ changedDir, baseDir, files: subject.artifact.files, isFix: playbook === 'fix', options });
        } finally {
          await closeWorkspace(run.base, changedDir);
          await closeWorkspace(run.base, baseDir);
        }
      }
      copyTree(subject.artifact.dir, scratch);
      const checks: Check[] = [];
      if (run.intake.isWebApp) checks.push(...(await verifyWebApp(scratch, this.dir(run, 'shots', stage.id), this.acceptance(run, subject), options)));
      const code = await verifyCode(scratch, options);
      return [...checks, ...(run.intake.isWebApp ? code.filter((c) => c.status !== 'skipped') : code)];
    } finally {
      fs.rmSync(scratch, { recursive: true, force: true });
    }
  }

  private acceptance(run: Run, subject: StageState): AcceptanceSet[] {
    const steps = (s: StageState | undefined) => ((s?.result as { acceptance?: BrowserStep[] } | null | undefined)?.acceptance ?? []) as BrowserStep[];
    const architect = steps(stageOf(run, 'architect'));
    const own = steps(subject).length > 0 ? steps(subject) : steps(stageOf(run, subject.subject));
    const critic = this.critique(run)?.acceptance ?? [];
    return [
      { steps: architect, basis: 'independent' as const, strict: true },
      { steps: critic, basis: 'independent' as const, by: 'critic' as const },
      { steps: own, basis: 'author' as const },
    ].filter((s) => s.steps.length > 0);
  }

  // --- Stopping, waiting, finishing --------------------------------------------------

  private bestStage(run: Run): StageState | null {
    if (run.intake.playbook === 'review') return [...run.stages].reverse().find((s) => s.state === 'done' && (s.role === 'synthesizer' || s.role === 'reviewer')) ?? null;
    const failed = (s: StageState) => checksFor(run, s.id).filter((c) => c.status === 'failed').length;
    const chain = run.stages.filter((s) => s.state === 'done' && ['synthesizer', 'repairer'].includes(s.role) && s.artifact);
    const drafts = run.stages.filter((s) => s.role === 'maker' && s.state === 'done');
    const first = drafts.length > 1 ? stageOf(run, this.winner(run)) : drafts[0];
    let best = first ?? null;
    // A later version replaces an earlier one unless it breaks more checks.
    for (const s of chain) if (!best || failed(s) <= failed(best)) best = s;
    return best;
  }

  private async askAfterStop(run: Run): Promise<void> {
    const stop = run.stop!;
    const catalog = loadCatalog(this.home)!;
    const options: Array<{ label: string; description: string; value: string }> = [];
    if (stop.reason === 'budget') {
      options.push({ label: 'Allow 4 more tasks', description: `Continue with a limit of ${run.budget + 4} child tasks.`, value: 'more' });
    } else {
      const broken = run.stages.find((s) => s.state === 'pending' && s.choice && (s.choice.chosen.poolId === stop.poolId || run.blocked.includes(`${s.choice.chosen.accountId}::${s.choice.chosen.modelId}`)));
      const from = broken?.choice?.chosen;
      let keepSwapping = false;
      if (from) {
        const everyone = await this.routeInput(run, catalog.accounts.filter((a) => a.usable));
        const swaps = swapsFor(from, everyone).sort((a, b) => Number(run.approved.includes(b.id)) - Number(run.approved.includes(a.id)));
        const swap = swaps[0];
        if (swap) {
          options.push(
            run.approved.includes(swap.id)
              ? { label: `Switch to ${swap.nickname}`, description: `Same model (${from.modelLabel}), another approved account.`, value: `swap:${swap.id}` }
              : { label: `Also allow ${swap.nickname}`, description: `Same model (${from.modelLabel}) on an account you have not approved. For this run only.`, value: `swap:${swap.id}` },
          );
          const approved = swaps.filter((a) => run.approved.includes(a.id)).length;
          if (stop.reason === 'limit' && approved > 1) {
            keepSwapping = true;
            options.push({ label: 'Switch as often as needed', description: `Same model, across your ${approved} other approved accounts, without asking again in this run.`, value: `swapall:${swap.id}` });
          }
        }
      }
      if (stop.reason === 'failure') options.push({ label: 'Try again', description: 'Run the failed stage once more on the same model.', value: 'retry' });
      const plan = run.stages.length > 0 ? await this.planRest(run) : null;
      // The same models on another account is what "Switch" already offers.
      const sameModels = keepSwapping && plan !== null && [...plan.route.choices.values()].every((c) => stageOf(run, c.stageId)?.choice?.chosen.modelId === c.chosen.modelId);
      if (plan && plan.route.unroutable.length === 0 && !sameModels) {
        const change = plan.after - plan.before;
        const names = [...new Set([...plan.route.choices.values()].filter((c) => stageOf(run, c.stageId)?.state === 'pending').map((c) => c.chosen.modelLabel))].slice(0, 3).join(', ');
        options.push({ label: 'Re-plan without it', description: `Use ${names}. Expected quality ${change < -0.05 ? `${Math.abs(change).toFixed(1)} points lower` : 'about the same'} (benchmark estimate).`, value: 'replan' });
      }
      if (stop.resumeAt) {
        const auto = catalog.features.scheduledTasks === true;
        options.push({ label: 'Wait and continue', description: `${stop.resumeKnown ? 'Resets' : 'Reset time unknown; try'} ${clockText(stop.resumeAt)}. ${auto ? 'T3 continues it in this chat on its own.' : 'Say "/conclave resume" then.'}`, value: 'wait' });
      }
    }
    if (this.bestStage(run)) options.push({ label: 'Finish with what is done', description: 'Get the best result so far, marked as partial.', value: 'finish' });
    if (options.length < 4) options.push({ label: 'Cancel', description: 'Stop here. Finished work and the trace are kept.', value: 'cancel' });
    if (options.length < 2) options.unshift({ label: 'Try again', description: 'Re-check the accounts and continue.', value: 'retry' });
    this.setAsk(run, 'limit', [{ id: 'next', header: 'Next step', question: `${stop.headline}. What next?${options.some((o) => o.value === 'cancel') ? '' : ' (Type "cancel" to stop for good.)'}`, multiSelect: false, options: options.slice(0, 4) }]);
  }

  private async acceptStopChoice(run: Run, value: string): Promise<void> {
    const stop = run.stop!;
    const go = () => this.restart(run);
    if (value.startsWith('swap:') || value.startsWith('swapall:')) {
      const id = value.slice(value.indexOf(':') + 1);
      if (value.startsWith('swapall:')) run.autoSwap = true;
      const account = loadCatalog(this.home)!.accounts.find((a) => a.id === id && a.usable);
      if (!account) throw new ProtocolError('That account is no longer available.');
      if (!run.approved.includes(id)) {
        run.approved.push(id);
        audit(this.home, { event: 'allowlist.extended', runId: run.id, account: id, by: 'user' }, this.now());
      }
      const from = run.stages.find((s) => s.state === 'pending' && s.choice && (s.choice.chosen.poolId === stop.poolId || run.blocked.includes(`${s.choice.chosen.accountId}::${s.choice.chosen.modelId}`)))?.choice?.chosen;
      if (from) this.swapTo(run, from, account);
      run.notes.push(`Continued on ${account.nickname}, your choice.`);
      return go();
    }
    if (value === 'replan') {
      this.applyRoute(run, (await this.planRest(run)).route);
      run.notes.push('Re-planned the remaining stages on the other approved accounts, your choice.');
      return go();
    }
    if (value === 'retry') {
      const last = run.attempts.filter((a) => a.status === 'failed').at(-1);
      if (last) run.blocked = run.blocked.filter((b) => b !== `${last.target.accountId}::${last.target.modelId}`);
      return go();
    }
    if (value === 'more') {
      run.budget += 4;
      return go();
    }
    if (value === 'wait') {
      // A minute of slack: providers round their reset times.
      const runAt = new Date(Math.max(Date.parse(stop.resumeAt!), this.now().getTime()) + 60_000).toISOString();
      run.status = 'waiting';
      run.schedule = { id: `schedule.${run.askCount}`, runAt, arranged: loadCatalog(this.home)?.features.scheduledTasks !== true };
      return;
    }
    if (value === 'finish') {
      this.cancelInFlight(run);
      for (const s of run.stages) if (s.state === 'pending') s.state = 'skipped';
      run.stop = null;
      run.status = 'running';
      run.notes.push('Finished early with the work that was done, your choice.');
      await this.finish(run, true);
      return;
    }
    this.cancelInFlight(run);
    run.status = 'cancelled';
    await this.finish(run);
  }

  /** Go on after a stop. A run that never started plans again, so the user confirms the plan that will run. */
  private restart(run: Run): void {
    run.stop = null;
    if (run.attempts.length === 0 && !run.confirmed) run.stages = [];
    run.status = run.stages.length === 0 ? 'setup' : 'running';
  }

  private pauseAction(run: Run): Action {
    const s = run.schedule!;
    if (!s.arranged) {
      return this.base(run, undefined, {
        type: 'schedule' as const,
        actionId: s.id,
        do: `Call schedule_task with exactly these arguments, then conclave_report with runId "${run.id}", this actionId and the result.`,
        arguments: {
          title: 'Resume council',
          prompt: `Use the conclave skill to resume run ${run.id}: call conclave_resume with runId "${run.id}" and follow the actions it returns.`,
          schedule: { type: 'once', runAt: s.runAt },
          bindToCurrentThread: true,
          clientRequestId: `conclave:${run.id}:${s.id}`,
        },
      });
    }
    const auto = loadCatalog(this.home)?.features.scheduledTasks === true && !s.manual;
    return this.base(run, undefined, {
      type: 'pause' as const,
      do: 'Tell the user the message, then end your turn.',
      message: auto ? `Paused. It continues here on its own at ${clockText(s.runAt)}. "/conclave resume" brings the choices back sooner.` : `Paused. After ${clockText(s.runAt)}, say "/conclave resume".`,
    });
  }

  private cancelInFlight(run: Run): void {
    for (const a of inFlight(run)) {
      if (a.taskId) run.cancelTasks.push(a.taskId);
      a.status = 'stale';
      a.endedAt = this.now().toISOString();
    }
    for (const s of run.stages) if (s.state === 'running') s.state = s.role === 'verify' ? 'skipped' : 'pending';
  }

  /** Pick the deliverable, judge how far it can be trusted, and hand it over. */
  private async finish(run: Run, partial = run.final?.partial ?? run.status !== 'running'): Promise<void> {
    const stage = this.bestStage(run);
    const ended = run.status === 'cancelled' || run.status === 'failed';
    if (!stage) {
      run.final = { trust: 'unverified', stageId: null, headline: ended ? '' : 'No result was produced.', answerPath: null, deliveredTo: null, patchPath: null, openFindings: [], partial };
      if (!ended) run.status = 'failed';
      return this.cleanup(run);
    }
    const checks = checksFor(run, stage.id);
    const result = stage.result as Partial<MakerResult & ReviewResult>;
    const review = run.intake.playbook === 'review';
    const located = review ? verifyFindings(result.findings ?? [], run.projectDir).confirmed : [];
    const critic = this.critique(run);
    const judgedThis = run.stages.find((s) => s.role === 'critic' && s.state === 'done')?.subject === stage.id;
    const open = review
      ? (result.findings ?? []).map((f, i) => ({ ...f, located: located[i] }))
      : (critic?.findings ?? []).filter((f) => judgedThis || f.severity === 'low');
    const final: FinalInfo = {
      trust: trustOf(run, checks, critic, judgedThis),
      stageId: stage.id,
      headline: result.summary ?? '',
      answerPath: stage.artifact && !run.intake.producesFiles ? path.join(stage.artifact.dir, 'answer.md') : null,
      deliveredTo: null,
      patchPath: stage.artifact?.patchPath ?? null,
      openFindings: open,
      partial,
    };
    if (run.intake.producesFiles && stage.artifact && !ended) {
      if (final.patchPath) {
        if (!run.applyChoice) {
          const n = stage.artifact.files.length;
          run.final = final;
          this.setAsk(run, 'deliver', [
            {
              id: 'deliver',
              header: 'Apply',
              question: `The council changed ${n} file${n === 1 ? '' : 's'}${final.trust === 'issues' ? ', and some checks still fail' : ''}. Apply it to your project?`,
              multiSelect: false,
              options: [
                { label: 'Apply', description: 'Edit your files. Nothing is committed.', value: 'apply' },
                { label: 'Keep as a patch', description: 'Your files stay as they are.', value: 'leave' },
              ],
            },
          ]);
          return;
        }
        if (run.applyChoice === 'apply') {
          const res = await applyPatch(run.projectDir!, final.patchPath);
          if (res.ok) final.deliveredTo = run.projectDir;
          else run.notes.push(`The patch no longer fits your files, so nothing was changed. ${res.detail}`);
        }
      } else {
        const home = run.projectDir && run.projectDir !== realPath(os.homedir());
        final.deliveredTo = home ? deliverNew(stage.artifact, run.projectDir!, slug(run.prompt)) : stage.artifact.dir;
      }
    }
    run.final = final;
    if (!judgedThis && !review && this.seriousFindings(run).length > 0 && stage.role === 'repairer') {
      run.notes.push(`Repaired after the critique, and not reviewed again: ${this.seriousFindings(run).map((f) => f.title).join('; ')}.`);
    }
    if (!ended) run.status = 'done';
    audit(this.home, { event: 'run.finished', runId: run.id, status: run.status, trust: final.trust, tasks: tasksUsed(run) }, this.now());
    await this.cleanup(run);
  }

  private async cleanup(run: Run): Promise<void> {
    if (!run.base) return;
    for (const a of run.attempts) if (a.workDir && a.status !== 'issued' && a.status !== 'running') await closeWorkspace(run.base, a.workDir).catch(() => undefined);
  }

  private async finalAction(run: Run): Promise<Action> {
    if (!run.final) await this.finish(run);
    const card = run.planOnly && run.stages.length > 0 ? await this.once(run, 'plan') : tasksUsed(run) > 0 ? await this.once(run, 'final') : undefined;
    const cancelTaskIds = [...new Set(run.cancelTasks)];
    return this.base(run, card, {
      type: 'final' as const,
      do: `${cancelTaskIds.length > 0 ? 'Call task_cancel for each of cancelTaskIds first. ' : ''}Post the message as your final answer, unchanged${card ? ', below the card' : ''}. Do not add claims of your own.`,
      message: finalMessage(run),
      cancelTaskIds,
    });
  }

  private askAction(run: Run, card?: Card): Action {
    const ask = run.ask!;
    return this.base(run, card, {
      type: 'ask' as const,
      actionId: ask.id,
      do: `Ask the user these questions with your question tool, using the labels exactly. Without such a tool, post plainText and end your turn. Then call conclave_report with runId "${run.id}", this actionId, and result {"<question id>": ["<chosen label>", …]}. Never answer for the user.`,
      questions: ask.questions,
      plainText: ask.questions
        .map((q, i) => `**${i + 1}. ${q.question}**${q.multiSelect ? ' (one or more)' : ''}\n${q.options.map((o, j) => `   ${j + 1}) ${o.label}: ${o.description}`).join('\n')}`)
        .join('\n\n'),
    });
  }

  // --- Read-only views -------------------------------------------------------------

  async overview() {
    const catalog = loadCatalog(this.home);
    const accounts = catalog?.accounts ?? [];
    const { of, probe } = await this.usageReader(accounts);
    return { catalog, coverage: coverageOf(accounts.filter((a) => a.usable)), probe, usageOf: of, candidates: candidatesFor };
  }
}

const TIERS = /(?:^|[^a-z])(opus|sonnet|haiku|pro|flash|mini|nano|lite|max|ultra|fast|small|medium|large)(?=$|[^a-z])/g;

/**
 * Whether T3 names a model that is not the chosen one. Providers use aliases and
 * dated names, so it takes a real contradiction: another known model, lab, tier or version.
 */
export function isOtherModel(executed: string, wanted: string): boolean {
  if (sameModelName(executed, wanted)) return false;
  const [a, b] = [resolveModelIdentity(executed).canonicalId, resolveModelIdentity(wanted).canonicalId];
  if (a !== null && b !== null) return a !== b;
  const labs = [inferLabFromLabel(executed), inferLabFromLabel(wanted)];
  if (!labs.includes('Unknown') && labs[0] !== labs[1]) return true;
  const facts = (x: string) => {
    const name = x.toLowerCase().replace(/^.*\//, '').replace(/[-_@]?20\d{2}-?\d{2}-?\d{2}/, '');
    return { tier: [...name.matchAll(TIERS)].map((m) => m[1]).sort().join(), version: (name.match(/\d+/g) ?? []).join('.') };
  };
  const [x, y] = [facts(executed), facts(wanted)];
  return Boolean((x.tier && y.tier && x.tier !== y.tier) || (x.version && y.version && x.version !== y.version));
}

/** Aliases such as a date suffix. Anything else is written to the audit log. */
function sameModelName(a: string, b: string): boolean {
  const plain = (x: string) => x.toLowerCase().replace(/[^a-z0-9]+/g, '');
  const [x, y] = [plain(a), plain(b)];
  return x === y || (/^20\d{6}$|^latest$/.test(x.replace(y, '')) && x.startsWith(y));
}

export function slug(prompt: string): string {
  const skip = new Set(['a', 'an', 'the', 'me', 'my', 'please', 'build', 'make', 'create', 'write', 'develop', 'implement', 'code', 'that', 'with', 'for', 'and', 'of', 'to', 'in', 'single', 'page', 'simple', 'small']);
  const words = prompt.toLowerCase().normalize('NFKD').replace(/[^a-z0-9\s-]/g, ' ').split(/[\s-]+/).filter((w) => w && !skip.has(w));
  return words.slice(0, 4).join('-').slice(0, 40) || 'conclave-result';
}

/** Checks that say something about the work itself, as opposed to "it parses". */
const SUBSTANTIVE = /^(?:tests|regression|citations|agreement|recompute|findings|web-flow-\d+)$/;

/**
 * "Verified" is a promise, so it needs all of this: nothing failed, someone other
 * than the author wrote the proof, and the proof is about the whole request.
 */
export function trustOf(run: Run, checks: Check[], critic: CriticResult | null, judgedThis: boolean): FinalInfo['trust'] {
  const serious = critic?.verdict === 'revise' ? critic.findings.filter((f) => f.severity !== 'low').length : 0;
  if (checks.some((c) => c.status === 'failed') || (judgedThis && serious > 0)) return 'issues';
  const passed = checks.filter((c) => c.status === 'passed' && SUBSTANTIVE.test(c.id));
  const approved = critic?.verdict === 'approve' && judgedThis;
  const has = (id: string) => passed.some((c) => c.id === id);
  if (passed.length === 0) return approved ? 'reviewed' : 'unverified';
  const outside = passed.filter((c) => c.basis !== 'author');

  // Quotes that exist do not make a finding right, and the old tests say nothing about new behaviour.
  if (outside.length === 0 || run.intake.playbook === 'review') return 'checked';
  if (!judgedThis && serious > 0) {
    // One serious point, and the critic's own test failed before and passes now: that proves the repair.
    const subject = run.stages.find((s) => s.role === 'critic' && s.state === 'done')?.subject;
    const before = subject ? checksFor(run, subject) : [];
    return serious === 1 && outside.some((c) => c.by === 'critic' && before.some((b) => b.id === c.id && b.status === 'failed')) ? 'verified' : 'checked';
  }
  if (run.intake.playbook === 'math') return has('recompute') && has('agreement') ? 'verified' : 'checked';
  if (run.intake.playbook === 'research') return approved ? 'verified' : 'checked';
  if (run.intake.changesProject) return approved && (run.intake.playbook !== 'fix' || has('regression')) ? 'verified' : 'checked';
  return 'verified';
}


const MAX_INLINE_ANSWER = 14_000;

export function finalMessage(run: Run): string {
  const f = run.final!;
  const out: string[] = [];
  if (run.status === 'cancelled') out.push(f.stageId ? 'Cancelled. The finished work is kept.' : 'Cancelled. Nothing was delivered.');
  else if (run.status === 'failed') out.push('The run stopped without a result.');
  if (f.headline && run.status !== 'failed') out.push(f.headline);

  if (f.answerPath && run.status !== 'failed') {
    const text = fs.readFileSync(f.answerPath, 'utf8');
    out.push(text.length <= MAX_INLINE_ANSWER ? text : `The full text is in [answer.md](${f.answerPath}).`);
    const cites = (stageOf(run, f.stageId)?.result as MakerResult | null)?.citations ?? [];
    if (cites.length > 0) out.push(`**Sources**\n${[...new Map(cites.map((c) => [c.url, c])).values()].slice(0, 20).map((c) => `- ${c.url}`).join('\n')}`);
  }
  if (f.deliveredTo) out.push(f.patchPath ? `Applied to your project. Nothing was committed. Patch: [change.patch](${f.patchPath})` : `Files: [${path.basename(f.deliveredTo)}](${f.deliveredTo})`);
  else if (f.patchPath) out.push(`Your files are unchanged. Patch: [change.patch](${f.patchPath})`);
  else if (run.status === 'cancelled' && f.stageId && run.intake.producesFiles) out.push(`Kept at ${stageOf(run, f.stageId)!.artifact!.dir}`);

  if (f.openFindings.length > 0) {
    const review = run.intake.playbook === 'review';
    out.push(
      `**${review ? 'Findings' : 'Still open'}**\n${f.openFindings
        .slice(0, review ? 40 : 8)
        .map((x) => `- **${x.severity}** ${x.title}${x.file ? ` (\`${x.file}${x.line ? `:${x.line}` : ''}\`)` : ''}${review ? `: ${x.detail}${x.fix ? ` Fix: ${x.fix}` : ''}${x.file && x.located === false ? ' _(not confirmed in the code; treat with care)_' : ''}` : ''}`)
        .join('\n')}`,
    );
  }
  if (f.stageId) {
    const checks = checksFor(run, f.stageId);
    const failed = checks.filter((c) => c.status === 'failed');
    const t = TRUST_TEXT[f.trust];
    out.push(`**${t.label}**${f.partial ? ' (partial run)' : ''}: ${trustMeaning(run)}.${failed.length > 0 ? ` Failing: ${failed.map((c) => `${c.name} (${c.summary})`).join('; ')}` : ''}`);
  }
  if (run.notes.length > 0) out.push(run.notes.map((n) => `- ${n}`).join('\n'));
  if (run.attempts.length > 0) out.push(`_Run ${run.id}: ${run.attempts.length} child task${run.attempts.length === 1 ? '' : 's'}._`);
  return out.join('\n\n');
}

export function modeName(mode: Mode | null): string {
  return mode ? mode[0]!.toUpperCase() + mode.slice(1) : 'Not set';
}
