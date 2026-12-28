import { scorePooled, type PooledScore } from '../radar/scoring.js';
import type { EffortLevel, RadarSnapshot } from '../types.js';
import { effortLevelOf, pickEffort, poolIdOf, type Account, type CatalogModel, type OptionValue } from './host.js';
import type { Mode, Strategy } from './prefs.js';
import { estimateUnits, type PoolUsage } from './usage.js';

export const RISK_AVERSION = 0.35;
/** Differences smaller than this are noise in the benchmark data. */
export const TIE_BAND = 1.0;
/** Quality floor: how far below a stage's best a balanced pick may fall. Rationale in docs/routing.md. */
export const QUALITY_FLOOR: Record<Mode, number> = { eco: 4, balanced: 2.5, max: 1.5 };
/** A critic from another lab is worth this many points before its family no longer matters. */
export const INDEPENDENCE_ALLOWANCE = 8;

export type Independence = 'cross-lab' | 'cross-family' | 'cross-model' | 'fresh-context';
const INDEPENDENCE_ORDER: Independence[] = ['cross-lab', 'cross-family', 'cross-model', 'fresh-context'];

export interface Candidate {
  accountId: string;
  nickname: string;
  driver: string;
  modelId: string;
  modelLabel: string;
  lab: string;
  family: string;
  provisional: boolean;
  poolId: string;
  effort: string | null;
  options: Record<string, OptionValue>;
  score: number;
  uncertainty: number;
  utility: number;
  coverage: number;
  evidence: PooledScore['topEvidence'];
  units: number;
}

export interface StageNeed {
  id: string;
  role: string;
  weights: Record<string, number>;
  effort: EffortLevel;
  /** Stages whose author this one must not share, if any alternative is good enough. */
  independentOf: string[];
  /** Use the model already chosen for this stage when it is still available. */
  sameAs?: string;
}

export interface StageChoice {
  stageId: string;
  chosen: Candidate;
  independence: Independence | null;
  reason: string;
  /** Best alternatives, one per model. */
  runnersUp: Array<{ modelLabel: string; lab: string; utility: number; why: string }>;
  /** Utility given up against the best allowed pick, in points. */
  concession: number;
}

export interface RouteInput {
  stages: StageNeed[];
  accounts: Account[];
  snapshot: RadarSnapshot | null;
  usageOf: (account: Account, model: CatalogModel) => PoolUsage;
  mode: Mode;
  strategy: Strategy;
  maxEffort: EffortLevel;
  maxPoolShare: number;
  /** `account::model` pairs that failed in this run. */
  blocked?: Set<string>;
  /** Already-made choices that must stay, such as finished stages. */
  fixed?: Map<string, Candidate>;
}

export interface PoolForecast {
  poolId: string;
  accountId: string;
  nickname: string;
  before: number;
  after: number;
  /** Where `before` comes from. `after` is always a forecast. */
  source: PoolUsage['source'];
  confidence: PoolUsage['confidence'];
  window: string;
  asOf: string | null;
  resetsAt: string | null;
}

export interface RouteResult {
  choices: Map<string, StageChoice>;
  unroutable: Array<{ stageId: string; reason: string }>;
  forecast: PoolForecast[];
}

const EFFORTS: EffortLevel[] = ['none', 'low', 'medium', 'high', 'xhigh', 'max'];
function capEffort(want: EffortLevel, cap: EffortLevel): EffortLevel {
  return EFFORTS.indexOf(want) <= EFFORTS.indexOf(cap) ? want : cap;
}

export function independenceBetween(a: Pick<Candidate, 'lab' | 'family' | 'modelId'>, b: Pick<Candidate, 'lab' | 'family' | 'modelId'>): Independence {
  if (a.lab !== b.lab && a.lab !== 'Unknown' && b.lab !== 'Unknown') return 'cross-lab';
  if (a.family !== b.family) return 'cross-family';
  if (a.modelId !== b.modelId) return 'cross-model';
  return 'fresh-context';
}

function weakest(candidate: Candidate, others: Candidate[]): Independence | null {
  if (others.length === 0) return null;
  const ranks = others.map((o) => INDEPENDENCE_ORDER.indexOf(independenceBetween(candidate, o)));
  return INDEPENDENCE_ORDER[Math.max(...ranks)]!;
}

export function candidatesFor(stage: StageNeed, input: RouteInput): Candidate[] {
  const out: Candidate[] = [];
  const effortTarget = capEffort(stage.effort, input.maxEffort);
  for (const account of input.accounts) {
    if (!account.usable) continue;
    for (const model of account.models) {
      if (input.blocked?.has(`${account.id}::${model.id}`)) continue;
      const pool = input.usageOf(account, model);
      if (pool.cooldownUntil || pool.used >= input.maxPoolShare) continue;
      const effort = pickEffort(model, effortTarget);
      // A model whose lowest setting is above the user's cap is out, not an exception.
      if (effort && effortLevelOf(effort) !== 'unknown' && EFFORTS.indexOf(effortLevelOf(effort)) > EFFORTS.indexOf(input.maxEffort)) continue;
      const pooled = scorePooled(input.snapshot, model.canonicalId, effortLevelOf(effort), stage.weights);
      out.push({
        accountId: account.id,
        nickname: account.nickname,
        driver: account.driver,
        modelId: model.id,
        modelLabel: model.label,
        lab: model.lab,
        family: model.family,
        provisional: model.provisional || pooled.observationCount === 0,
        poolId: poolIdOf(account.id, model.poolKey),
        effort,
        options: { ...model.pinnedOptions, ...(model.effort && effort ? { [model.effort.optionId]: effort } : {}) },
        score: pooled.score,
        uncertainty: pooled.uncertainty,
        utility: Number((pooled.score - RISK_AVERSION * pooled.uncertainty).toFixed(2)),
        coverage: pooled.coverage,
        evidence: pooled.topEvidence,
        units: estimateUnits(model, effort, stage.role),
      });
    }
  }
  return out;
}

/** Same rule for every stage: measured beats unmeasured, then utility, then evidence, then a stable order. */
function byQuality(a: Candidate, b: Candidate): number {
  if (a.provisional !== b.provisional) return a.provisional ? 1 : -1;
  const diff = b.utility - a.utility;
  if (Math.abs(diff) > 1e-9) return diff;
  return b.coverage - a.coverage || a.modelId.localeCompare(b.modelId) || a.accountId.localeCompare(b.accountId);
}

interface Slot {
  stage: StageNeed;
  all: Candidate[];
}

/** Candidates a stage may use, given the authors it must be independent of. */
function allowed(slot: Slot, authors: Candidate[], floor: number | null): { list: Candidate[]; best: Candidate; level: Independence | null } | null {
  const sorted = [...slot.all].sort(byQuality);
  const top = sorted[0];
  if (!top) return null;
  let pool = sorted;
  let level: Independence | null = null;
  if (authors.length > 0) {
    for (const want of INDEPENDENCE_ORDER) {
      const rank = INDEPENDENCE_ORDER.indexOf(want);
      const matching = sorted.filter((c) => INDEPENDENCE_ORDER.indexOf(weakest(c, authors)!) <= rank);
      const lead = matching[0];
      // An unmeasured model never wins on independence alone.
      if (lead && ((lead.provisional === top.provisional && top.utility - lead.utility <= INDEPENDENCE_ALLOWANCE) || want === 'fresh-context')) {
        pool = matching;
        level = want;
        break;
      }
    }
  }
  const best = pool[0]!;
  const list = pool.filter((c) => c.provisional === best.provisional && best.utility - c.utility <= (floor ?? 0) + 1e-9);
  return { list, best, level };
}

export function routeCouncil(input: RouteInput): RouteResult {
  const usage = new Map<string, PoolUsage>();
  const owner = new Map<string, Account>();
  for (const account of input.accounts) {
    for (const model of account.models) {
      const u = input.usageOf(account, model);
      const old = usage.get(u.poolId);
      if (!old || u.used > old.used) usage.set(u.poolId, u);
      owner.set(u.poolId, account);
    }
  }
  const slots: Slot[] = input.stages.map((stage) => ({ stage, all: candidatesFor(stage, input) }));
  const picks = new Map<string, Candidate>(input.fixed ?? []);
  const floor = input.strategy === 'spread' ? QUALITY_FLOOR[input.mode] : null;
  const unroutable: RouteResult['unroutable'] = [];

  const authorsOf = (stage: StageNeed, from: Map<string, Candidate>) =>
    stage.independentOf.map((id) => from.get(id)).filter((c): c is Candidate => c !== undefined);

  const loadOf = (from: Map<string, Candidate>) => {
    const load = new Map<string, number>();
    for (const slot of slots) {
      const c = from.get(slot.stage.id);
      if (c) load.set(c.poolId, (load.get(c.poolId) ?? 0) + c.units);
    }
    return load;
  };
  const projected = (poolId: string, units: number) => {
    const u = usage.get(poolId);
    return u ? u.used + units * u.perUnit : units;
  };

  // Pass 1: best quality per stage. Interchangeable accounts go to the emptier pool.
  for (const slot of slots) {
    if (picks.has(slot.stage.id)) continue;
    const same = slot.stage.sameAs ? picks.get(slot.stage.sameAs) : undefined;
    const options = allowed(slot, authorsOf(slot.stage, picks), null);
    if (!options) {
      unroutable.push({ stageId: slot.stage.id, reason: 'No approved account has a usable model with quota left.' });
      continue;
    }
    const stay = same && slot.all.find((c) => c.accountId === same.accountId && c.modelId === same.modelId);
    const model = stay ?? options.best;
    const load = loadOf(picks);
    const twins = slot.all.filter((c) => c.modelId === model.modelId && c.driver === model.driver);
    const pick = stay ?? twins.sort((a, b) => projected(a.poolId, load.get(a.poolId) ?? 0) - projected(b.poolId, load.get(b.poolId) ?? 0) || a.accountId.localeCompare(b.accountId))[0]!;
    picks.set(slot.stage.id, pick);
  }

  // Pass 2 (spread): lower the fullest pool, one move at a time, inside the quality floor.
  if (floor !== null) {
    const movable = slots.filter((s) => picks.has(s.stage.id) && !input.fixed?.has(s.stage.id));
    const vector = (from: Map<string, Candidate>) => {
      const load = loadOf(from);
      return [...usage.keys()].map((id) => projected(id, load.get(id) ?? 0)).sort((a, b) => b - a);
    };
    const quality = (from: Map<string, Candidate>) => movable.reduce((sum, s) => sum + from.get(s.stage.id)!.utility, 0);
    const better = (a: number[], b: number[]) => {
      for (let i = 0; i < a.length; i++) if (Math.abs(a[i]! - b[i]!) > 1e-9) return a[i]! < b[i]!;
      return false;
    };
    const legal = (from: Map<string, Candidate>) =>
      movable.every((slot) => {
        const options = allowed(slot, authorsOf(slot.stage, from), floor);
        const c = from.get(slot.stage.id)!;
        return options?.list.some((o) => o.accountId === c.accountId && o.modelId === c.modelId) ?? false;
      });
    let current = vector(picks);
    for (let round = 0; round < 40; round++) {
      let best: { map: Map<string, Candidate>; vec: number[]; q: number } | null = null;
      for (const slot of movable) {
        for (const option of slot.all) {
          const now = picks.get(slot.stage.id)!;
          if (option.accountId === now.accountId && option.modelId === now.modelId) continue;
          const trial = new Map(picks).set(slot.stage.id, option);
          const vec = vector(trial);
          if (!better(vec, current)) continue;
          if (best && !better(vec, best.vec) && !(!better(best.vec, vec) && quality(trial) > best.q)) continue;
          if (legal(trial)) best = { map: trial, vec, q: quality(trial) };
        }
      }
      if (!best) break;
      for (const [id, c] of best.map) picks.set(id, c);
      current = best.vec;
    }
  }

  const choices = new Map<string, StageChoice>();
  for (const slot of slots) {
    const chosen = picks.get(slot.stage.id);
    if (!chosen || input.fixed?.has(slot.stage.id)) continue;
    const authors = authorsOf(slot.stage, picks);
    const options = allowed(slot, authors, null)!;
    const concession = Number(Math.max(0, options.best.utility - chosen.utility).toFixed(2));
    const seen = new Set([chosen.modelId]);
    const runnersUp = [...slot.all]
      .sort(byQuality)
      .filter((c) => (seen.has(c.modelId) ? false : (seen.add(c.modelId), true)))
      .slice(0, 3)
      .map((c) => ({
        modelLabel: c.modelLabel,
        lab: c.lab,
        utility: c.utility,
        why:
          c.utility > chosen.utility
            ? authors.length > 0 && INDEPENDENCE_ORDER.indexOf(weakest(c, authors)!) > INDEPENDENCE_ORDER.indexOf(weakest(chosen, authors)!)
              ? 'scored higher but is less independent of the author'
              : 'scored higher; passed over to spread usage'
            : c.provisional
              ? 'no benchmark evidence'
              : `${(chosen.utility - c.utility).toFixed(1)} points lower`,
      }));
    choices.set(slot.stage.id, {
      stageId: slot.stage.id,
      chosen,
      independence: weakest(chosen, authors),
      reason: explain(chosen, runnersUp[0], concession),
      runnersUp,
      concession,
    });
  }

  const load = loadOf(new Map([...picks].filter(([id]) => !input.fixed?.has(id))));
  const forecast: PoolForecast[] = [...usage.values()]
    .map((u) => ({
      poolId: u.poolId,
      accountId: owner.get(u.poolId)!.id,
      nickname: owner.get(u.poolId)!.nickname,
      before: u.used,
      after: Math.min(1, projected(u.poolId, load.get(u.poolId) ?? 0)),
      source: u.source,
      confidence: u.confidence,
      window: u.window,
      asOf: u.asOf,
      resetsAt: u.resetsAt,
    }))
    .sort((a, b) => b.after - b.before - (a.after - a.before) || a.nickname.localeCompare(b.nickname));
  return { choices, unroutable, forecast };
}

function explain(c: Candidate, next: StageChoice['runnersUp'][number] | undefined, concession: number): string {
  if (c.provisional) return 'No public benchmark covers this model yet, so it was picked on availability alone.';
  const names = c.evidence.slice(0, 2).map((e) => e.benchmark).join(' and ');
  const base = `Benchmark score ${c.score.toFixed(0)} ± ${c.uncertainty.toFixed(0)}${names ? ` (${names})` : ''}`;
  if (concession > 0) return `${base}; ${concession.toFixed(1)} points under the best, to spread usage.`;
  if (next && Math.abs(c.utility - next.utility) < TIE_BAND) return `${base}; a near tie with ${next.modelLabel}.`;
  return `${base}.`;
}

/** Approved accounts of the same driver that serve the same model and have room. */
export function swapsFor(candidate: Candidate, input: Pick<RouteInput, 'accounts' | 'usageOf' | 'maxPoolShare' | 'blocked'>): Account[] {
  return input.accounts.filter((account) => {
    if (!account.usable || account.id === candidate.accountId || account.driver !== candidate.driver) return false;
    const model = account.models.find((m) => m.id === candidate.modelId);
    if (!model || input.blocked?.has(`${account.id}::${model.id}`)) return false;
    const pool = input.usageOf(account, model);
    return !pool.cooldownUntil && pool.used < input.maxPoolShare;
  });
}
