import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { appendJsonLine, ensureDir, getConclavePaths, readJsonIfExists, withFileLock, writeJsonAtomic } from '../storage.js';
import type { Failure } from './limits.js';
import type { Intake, PlannedStage } from './plan.js';
import type { Mode, ModeChoice, Remember, Strategy } from './prefs.js';
import type { Candidate, PoolForecast, StageChoice } from './router.js';
import type { Check } from './verify.js';
import type { Artifact, Base } from './workspace.js';

export const PROTOCOL_VERSION = 1;

export type RunStatus = 'setup' | 'running' | 'stopped' | 'waiting' | 'done' | 'cancelled' | 'failed';

export interface StageState extends PlannedStage {
  state: 'pending' | 'running' | 'done' | 'skipped' | 'failed';
  choice: StageChoice | null;
  /** The validated result file. */
  result: Record<string, unknown> | null;
  artifact: Artifact | null;
  checks: Check[];
  /** For local checks: the process running them, so a crash is noticed. */
  worker: { pid: number; startedAt: string } | null;
  startedAt: string | null;
  endedAt: string | null;
}

export interface Attempt {
  id: string;
  stageId: string;
  n: number;
  target: Candidate;
  clientRequestId: string;
  status: 'issued' | 'running' | 'done' | 'failed' | 'stale';
  taskId: string | null;
  childThreadId: string | null;
  briefPath: string;
  resultPath: string;
  workDir: string | null;
  /** Judges see neutral letters; this maps them back. */
  labels: Record<string, string>;
  issuedAt: string;
  endedAt: string | null;
  failure: Failure | null;
  executedModel: string | null;
  /** A report proved that the chosen account and model ran this task. */
  matched?: boolean;
  /** How often T3 gave no clear answer to the start of this task. */
  unclearStarts?: number;
  attention: 'approval' | 'question' | null;
}

export interface QuestionOption {
  label: string;
  description: string;
}
export interface Question {
  id: string;
  header: string;
  question: string;
  multiSelect: boolean;
  options: QuestionOption[];
}
export interface PendingAsk {
  id: string;
  purpose: 'setup' | 'confirm' | 'limit' | 'deliver';
  questions: Question[];
  /** question id -> option label -> value */
  values: Record<string, Record<string, string>>;
}

export interface StopInfo {
  reason: 'limit' | 'auth' | 'budget' | 'failure' | 'unroutable';
  headline: string;
  detail: string;
  poolId: string | null;
  resumeAt: string | null;
  resumeKnown: boolean;
  before: number | null;
  after: number | null;
}

export type Trust = 'verified' | 'checked' | 'reviewed' | 'unverified' | 'issues';

export interface FinalInfo {
  trust: Trust;
  stageId: string | null;
  headline: string;
  answerPath: string | null;
  deliveredTo: string | null;
  patchPath: string | null;
  openFindings: Array<{ severity: string; title: string; detail: string; file?: string | null; line?: number | null; fix?: string; located?: boolean }>;
  partial: boolean;
}

export interface Run {
  schemaVersion: 2;
  protocol: number;
  id: string;
  createdAt: string;
  updatedAt: string;
  threadId: string | null;
  projectDir: string | null;
  prompt: string;
  planOnly: boolean;
  status: RunStatus;
  intake: Intake;
  modeChoice: ModeChoice | null;
  mode: Mode | null;
  modeWhy: string;
  strategy: Strategy | null;
  remember: Remember | null;
  approved: string[];
  approvalSource: string | null;
  confirmed: boolean;
  budget: number;
  stages: StageState[];
  attempts: Attempt[];
  forecast: PoolForecast[];
  usageNote: string;
  radar: { generatedAt: string; sources: number } | null;
  base: Base | null;
  /** `account::model` pairs that failed in this run. */
  blocked: string[];
  /** The user said: move to another approved account with the same model, and do not ask again. */
  autoSwap?: boolean;
  ask: PendingAsk | null;
  askCount: number;
  /** Ignore remembered choices: the user asked to choose, or has started choosing. */
  chooseAccounts?: boolean;
  setupAnswers: Record<string, string[]>;
  stop: StopInfo | null;
  schedule: { id: string; runAt: string; arranged: boolean; manual?: boolean } | null;
  notes: string[];
  cancelTasks: string[];
  applyChoice: 'apply' | 'leave' | null;
  final: FinalInfo | null;
  cardCount: number;
  shownCards: string[];
}

export function newRunId(now: Date): string {
  return `${now.toISOString().slice(0, 10).replaceAll('-', '')}-${crypto.randomBytes(4).toString('hex')}`;
}

export function runDir(home: string | undefined, id: string): string {
  if (!/^[0-9]{8}-[0-9a-f]{8}$/.test(id)) throw new Error(`"${id.slice(0, 40)}" is not a run ID.`);
  return path.join(getConclavePaths(home).runsDir, id);
}

export function loadRun(home: string | undefined, id: string): Run {
  const file = path.join(runDir(home, id), 'run.json');
  const run = readJsonIfExists<Run>(file);
  if (!run) throw new Error(`There is no run ${id} on this machine.`);
  if (run.schemaVersion !== 2) throw new Error(`Run ${id} was made by another Conclave version and cannot be continued.`);
  return run;
}

export function saveRun(home: string | undefined, run: Run, now: Date): void {
  run.updatedAt = now.toISOString();
  writeJsonAtomic(path.join(runDir(home, run.id), 'run.json'), run);
}

export function withRun<T>(home: string | undefined, id: string, fn: () => Promise<T>): Promise<T> {
  const dir = runDir(home, id);
  if (!fs.existsSync(dir)) ensureDir(dir);
  return withFileLock(path.join(dir, '.lock'), fn, { timeoutMs: 30_000 });
}

export function listRuns(home?: string): Run[] {
  const dir = getConclavePaths(home).runsDir;
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((n) => /^[0-9]{8}-[0-9a-f]{8}$/.test(n))
    .flatMap((id) => {
      try {
        return [loadRun(home, id)];
      } catch {
        return [];
      }
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** One line per decision that matters. Never holds the request, results or secrets. */
export function audit(home: string | undefined, entry: Record<string, unknown> & { event: string }, now: Date): void {
  appendJsonLine(getConclavePaths(home).auditPath, { at: now.toISOString(), ...entry });
}

export const isOver = (run: Run) => run.status === 'done' || run.status === 'cancelled' || run.status === 'failed';
export const stageOf = (run: Run, id: string | null | undefined) => run.stages.find((s) => s.id === id);
export const inFlight = (run: Run) => run.attempts.filter((a) => a.status === 'issued' || a.status === 'running');
export const tasksUsed = (run: Run) => run.attempts.length;

/** Every check known for a stage's work; a later pass replaces an earlier one. */
export function checksFor(run: Run, stageId: string): Check[] {
  const merged = new Map<string, Check>();
  for (const s of run.stages) if (s.role === 'verify' && s.subject === stageId && s.state === 'done') for (const c of s.checks) merged.set(c.id, c);
  return [...merged.values()];
}

export const TRUST_TEXT: Record<Trust, { label: string; meaning: string }> = {
  verified: { label: 'Verified', meaning: 'independent checks ran on this machine and passed' },
  checked: { label: 'Checked', meaning: 'the checks passed, but part of the work has no independent confirmation' },
  reviewed: { label: 'Reviewed', meaning: 'another model approved it; no automatic check applies' },
  unverified: { label: 'Unverified', meaning: 'nothing confirmed it' },
  issues: { label: 'Open issues', meaning: 'at least one check or serious finding is unresolved' },
};

/** The meaning of the label for this run, without claiming more independence than it had. */
export function trustMeaning(run: Run): string {
  const trust = run.final!.trust;
  const alone = trust === 'reviewed' && run.stages.some((s) => s.role === 'critic' && s.state === 'done' && s.choice?.independence === 'fresh-context');
  return alone ? 'the same model approved it in a fresh session; no automatic check applies' : TRUST_TEXT[trust].meaning;
}
