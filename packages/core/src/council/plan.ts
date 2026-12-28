import type { Capability, EffortLevel } from '../types.js';
import type { Mode, ModeChoice } from './prefs.js';
import type { StageNeed } from './router.js';

export const PLAYBOOKS = ['build', 'fix', 'review', 'research', 'write', 'math', 'answer'] as const;
export type Playbook = (typeof PLAYBOOKS)[number];

export type StageRole = 'architect' | 'maker' | 'critic' | 'judge' | 'synthesizer' | 'repairer' | 'reviewer' | 'verify';

export interface PlannedStage extends StageNeed {
  role: StageRole;
  title: string;
  dependsOn: string[];
  /** `if-needed` stages run only when a check failed or a finding needs work. */
  condition: 'always' | 'if-needed';
  /** The stage whose artifact this one judges, checks or continues. */
  subject: string | null;
}

export interface Intake {
  playbook: Playbook;
  /** The request changes files, as opposed to asking for text. */
  producesFiles: boolean;
  isWebApp: boolean;
  /** Works on the user's existing project instead of making something new. */
  changesProject: boolean;
  complexity: number;
  risk: number;
  weights: Partial<Record<Capability, number>>;
  signals: string[];
}

const SIGNALS: Array<{ playbook: Playbook; weight: number; regex: RegExp }> = [
  { playbook: 'review', weight: 4, regex: /\b(?:code[- ]?review|review (?:this|the|my|our)|audit|critique (?:this|my|the)|look over|find (?:the )?(?:bugs|problems|issues) in)\b/i },
  { playbook: 'fix', weight: 3.5, regex: /\b(?:fix(?:es|ing)?|debug|bug|broken|crash(?:es|ing)?|regression|failing|stack ?trace|race condition|memory leak|doesn['’]t work|not working|(?:it|which|now|app|code|page|function|server|build) throws|throwing)\b/i },
  { playbook: 'math', weight: 3.5, regex: /\b(?:prove|proof|theorem|lemma|integral|eigenvalue|probability|combinatorics|equation|solve for|expected (?:value|number)|derive|markov|how many (?:different|distinct|ways|possible)|lowest terms|(?:smallest|largest|minimum|maximum) possible|give one (?:integer|number)|knights? and knaves?|knave)\b/i },
  { playbook: 'research', weight: 3, regex: /\b(?:research|literature|sources?|cite|citations?|survey of|state of the art|compare (?:the )?(?:options|papers|studies)|fact-?check|evidence for|synthesi[sz]e)\b/i },
  { playbook: 'write', weight: 2.5, regex: /\b(?:write|draft|rewrite|edit)\b[^.\n]{0,40}?\b(?:essay|article|blog|post|email|letter|report|memo|proposal|rfc|readme|docs?|documentation|speech|story|copy|summary|guide)\b/i },
  { playbook: 'build', weight: 3, regex: /\b(?:build|create|make|implement|code|develop|add|refactor|port|migrate|write)\b(?:[^.\n]|\.\w){0,60}?\b(?:app|site|website|page|dashboard|tool|script|function|class|module|api|server|cli|component|feature|game|library|parser|bot|extension|endpoint|test|form|calculator|algorithm|tracker|timer|stopwatch|clock|quiz(?:ze)?|widget|converter|to-?do(?: list)?|gallery|portfolio|generator|simulator|visuali[sz]er|plugin|package|program|code)s?\b/i },
  { playbook: 'build', weight: 1.5, regex: /\b(?:html|css|javascript|typescript|react|python|rust|sql|storefront|landing page|web ?app|frontend|backend)\b/i },
];

const WEIGHTS: Record<Playbook, Partial<Record<Capability, number>>> = {
  build: { agentic_coding: 0.5, algorithmic_coding: 0.25, instruction_following: 0.25 },
  fix: { agentic_coding: 0.5, algorithmic_coding: 0.25, reasoning: 0.25 },
  review: { agentic_coding: 0.4, reasoning: 0.4, factuality: 0.2 },
  research: { research: 0.4, factuality: 0.35, long_context: 0.15, writing: 0.1 },
  write: { writing: 0.55, instruction_following: 0.25, reasoning: 0.2 },
  math: { math: 0.6, reasoning: 0.4 },
  answer: { reasoning: 0.5, factuality: 0.25, instruction_following: 0.25 },
};

const CRITIC_WEIGHTS: Record<Playbook, Partial<Record<Capability, number>>> = {
  build: { agentic_coding: 0.4, reasoning: 0.4, frontend_webdev: 0.2 },
  fix: { reasoning: 0.5, agentic_coding: 0.5 },
  review: { reasoning: 0.6, factuality: 0.4 },
  research: { factuality: 0.55, reasoning: 0.25, research: 0.2 },
  write: { writing: 0.4, reasoning: 0.35, instruction_following: 0.25 },
  math: { math: 0.55, reasoning: 0.45 },
  answer: { reasoning: 0.55, factuality: 0.45 },
};

const WEB = /\b(?:web ?(?:app|site|page)|website|landing page|storefront|dashboard|index\.html|html (?:page|file|form)|single[- ]page|browser (?:game|app)|invoice app|calculator app)\b/i;
const PAGE_LIKE = /\b(?:html|frontend|page|calculator|timer|stopwatch|tracker|game|quiz|widget|converter|to-?do(?: list)?|form|gallery|portfolio)\b/i;
const NOT_WEB = /\b(?:cli|command[- ]line|terminal|script|python|rust|golang|java|c\+\+|library|package|module|function|class|api|server|bot|plugin|extension|ios|android|swift|kotlin)\b/i;
const RISK = /\b(?:production|security|auth(?:entication)?|payment|billing|migration|medical|legal|financial|safety|critical|encrypt|concurren|race|irreversible|data loss)\w*/gi;

const NEW_THING = /^\W*(?:please )?(?:(?:can|could) you )?(?:build|create|make|write|implement|develop|design|code)\b/i;
const OWN_PROJECT = /\b(?:(?:this|my|our|existing|current) (?:\w+ )?(?:app|project|repo(?:sitory)?|codebase|code ?base|site|website|api|server)|(?:in|to|into|for) the (?:existing |current )?(?:app|project|repo(?:sitory)?|codebase|site|api|server))\b/i;
const EXISTING = /^\W*(?:please )?(?:add|refactor|port|migrate|update|change|extend|rename|remove|integrate|upgrade|convert|improve|clean up)\b|\b(?:this|the|my|our) (?:existing |current )?(?:app|project|repo(?:sitory)?|codebase|code ?base|page|site|api|server|component)\b/i;

export function analyzeRequest(prompt: string, hint?: Playbook): Intake {
  const text = prompt.trim();
  const scores = new Map<Playbook, number>();
  const signals: string[] = [];
  for (const s of SIGNALS) {
    const match = text.match(s.regex);
    if (!match) continue;
    // Words near the start usually state the job; later ones describe the content.
    const early = (match.index ?? 0) < 60 ? 1 : 0.6;
    scores.set(s.playbook, (scores.get(s.playbook) ?? 0) + s.weight * early);
    signals.push(match[0].toLowerCase().replace(/\s+/g, ' ').slice(0, 40));
  }
  // "write a post about apps" and "write a script that drafts posts": the first noun is the thing wanted.
  const ends = (p: Playbook) => {
    const m = SIGNALS.filter((s) => s.playbook === p && s.weight >= 2).map((s) => text.match(s.regex)).find(Boolean);
    return m ? m.index! + m[0].length : Infinity;
  };
  if (scores.has('write') && scores.has('build')) scores.set(ends('write') < ends('build') ? 'write' : 'build', 6);
  // "Write a module that throws on bad input" asks for something new. Words like "throws" describe it.
  if (NEW_THING.test(text)) for (const p of ['fix', 'review'] as const) if (scores.has(p)) scores.set(p, scores.get(p)! * 0.4);
  const ranked = [...scores].sort((a, b) => b[1] - a[1]);
  const playbook = hint ?? ranked[0]?.[0] ?? 'answer';
  const isWebApp = playbook === 'build' && (WEB.test(text) || (PAGE_LIKE.test(text) && !NOT_WEB.test(text)));
  const words = text.split(/\s+/).length;
  const demands = (text.match(/^\s*(?:[-*]|\d+[.)])\s+/gm) ?? []).length + (text.match(/\b(?:must|should|also|including|support|handle)\b/gi) ?? []).length;
  const complexity = Math.min(1, words / 260 + demands / 14 + (isWebApp ? 0.15 : 0));
  const risk = Math.min(1, new Set((text.match(RISK) ?? []).map((w) => w.toLowerCase())).size / 3);
  return {
    playbook,
    producesFiles: playbook === 'build' || playbook === 'fix',
    isWebApp,
    changesProject: playbook === 'fix' || playbook === 'review' || (playbook === 'build' && (NEW_THING.test(text) ? OWN_PROJECT : EXISTING).test(text)),
    complexity: Number(complexity.toFixed(2)),
    risk: Number(risk.toFixed(2)),
    weights: isWebApp ? { frontend_webdev: 0.5, agentic_coding: 0.35, instruction_following: 0.15 } : WEIGHTS[playbook],
    signals,
  };
}

/** Auto mode: a readable rule, not a model call. `headroom` is the free share of the emptiest approved pool. */
export function resolveMode(choice: ModeChoice, intake: Intake, headroom: number): { mode: Mode; why: string } {
  if (choice !== 'auto') return { mode: choice, why: '' };
  if (headroom < 0.15) return { mode: 'eco', why: 'Your approved accounts are nearly out of room.' };
  const need = 0.6 * intake.complexity + 0.4 * intake.risk;
  if (need >= 0.62 && headroom >= 0.4) return { mode: 'max', why: 'The request is long or high-stakes and your accounts have room.' };
  if (need < 0.12 && intake.playbook !== 'math' && intake.playbook !== 'review') return { mode: 'eco', why: 'The request is short and low-risk.' };
  return { mode: 'balanced', why: 'An independent check is worth it here.' };
}

const EFFORT: Record<Mode, { make: EffortLevel; think: EffortLevel; judge: EffortLevel }> = {
  eco: { make: 'medium', think: 'medium', judge: 'medium' },
  balanced: { make: 'high', think: 'high', judge: 'high' },
  max: { make: 'xhigh', think: 'high', judge: 'high' },
};

export function buildPlan(intake: Intake, mode: Mode, options: { drafts?: number } = {}): PlannedStage[] {
  const effort = EFFORT[mode];
  const make = intake.weights as Record<string, number>;
  const judge = CRITIC_WEIGHTS[intake.playbook] as Record<string, number>;
  const stage = (s: Partial<PlannedStage> & Pick<PlannedStage, 'id' | 'role' | 'title'>): PlannedStage => ({
    weights: s.role === 'critic' || s.role === 'judge' ? judge : s.role === 'architect' ? { reasoning: 0.6, instruction_following: 0.4 } : make,
    effort: s.role === 'architect' ? effort.think : s.role === 'critic' || s.role === 'judge' ? effort.judge : effort.make,
    independentOf: [],
    dependsOn: [],
    condition: 'always',
    subject: null,
    ...s,
  });
  const verify = (id: string, subject: string, dependsOn: string[], condition: PlannedStage['condition'] = 'always') =>
    stage({ id, role: 'verify', title: 'Local checks', subject, dependsOn, condition, weights: {} });

  if (intake.playbook === 'review') {
    const count = mode === 'eco' ? 1 : mode === 'balanced' ? 2 : 3;
    const reviewers = Array.from({ length: count }, (_, i) => `review_${'abc'[i]}`);
    const out = reviewers.map((id, i) =>
      stage({ id, role: 'reviewer', title: count === 1 ? 'Review' : `Reviewer ${'ABC'[i]}`, independentOf: reviewers.slice(0, i), effort: effort.think }),
    );
    if (count === 1) return [...out, verify('verify', 'review_a', ['review_a'])];
    return [
      ...out,
      stage({ id: 'merge', role: 'synthesizer', title: 'Merge and re-check findings', dependsOn: reviewers, weights: judge, effort: effort.judge }),
      verify('verify', 'merge', ['merge']),
    ];
  }

  if (mode === 'eco') {
    return [
      stage({ id: 'draft', role: 'maker', title: 'Draft' }),
      verify('verify', 'draft', ['draft']),
      stage({ id: 'repair', role: 'repairer', title: 'Targeted repair', dependsOn: ['verify'], subject: 'draft', sameAs: 'draft', condition: 'if-needed' }),
      verify('verify_repair', 'repair', ['repair'], 'if-needed'),
    ];
  }

  if (mode === 'balanced') {
    return [
      stage({ id: 'draft', role: 'maker', title: 'Draft' }),
      verify('verify', 'draft', ['draft']),
      stage({ id: 'critique', role: 'critic', title: 'Blind critique', dependsOn: ['verify'], subject: 'draft', independentOf: ['draft'] }),
      verify('verify_critic', 'draft', ['critique'], 'if-needed'),
      stage({ id: 'repair', role: 'repairer', title: 'Repair', dependsOn: ['verify_critic'], subject: 'draft', sameAs: 'draft', condition: 'if-needed' }),
      verify('verify_repair', 'repair', ['repair'], 'if-needed'),
    ];
  }

  const drafts = Array.from({ length: Math.min(3, Math.max(2, options.drafts ?? 2)) }, (_, i) => `draft_${'abc'[i]}`);
  const checks = drafts.map((d) => d.replace('draft', 'check'));
  return [
    stage({ id: 'architect', role: 'architect', title: 'Plan and acceptance tests' }),
    ...drafts.map((id, i) => stage({ id, role: 'maker', title: `Draft ${'ABC'[i]}`, dependsOn: ['architect'], independentOf: drafts.slice(0, i) })),
    ...drafts.map((d, i) => verify(checks[i]!, d, [d])),
    stage({ id: 'judge_a', role: 'judge', title: 'Blind judge 1', dependsOn: checks }),
    stage({ id: 'judge_b', role: 'judge', title: 'Blind judge 2', dependsOn: checks, independentOf: ['judge_a'] }),
    stage({ id: 'synthesis', role: 'synthesizer', title: 'Synthesis', dependsOn: ['judge_a', 'judge_b'] }),
    verify('verify', 'synthesis', ['synthesis']),
    stage({ id: 'audit', role: 'critic', title: 'Adversarial audit', dependsOn: ['verify'], subject: 'synthesis', independentOf: ['synthesis'] }),
    verify('verify_critic', 'synthesis', ['audit'], 'if-needed'),
    stage({ id: 'repair', role: 'repairer', title: 'Repair', dependsOn: ['verify_critic'], subject: 'synthesis', sameAs: 'synthesis', condition: 'if-needed' }),
    verify('verify_repair', 'repair', ['repair'], 'if-needed'),
    stage({ id: 'repair_2', role: 'repairer', title: 'Second repair', dependsOn: ['verify_repair'], subject: 'repair', sameAs: 'synthesis', condition: 'if-needed' }),
    verify('verify_repair_2', 'repair_2', ['repair_2'], 'if-needed'),
  ];
}

/** How far below the best a third (or second) draft's model may be and still help. */
export const EXTRA_DRAFT_LIMIT = 4;

export function modelStages(plan: PlannedStage[]): PlannedStage[] {
  return plan.filter((s) => s.role !== 'verify');
}
