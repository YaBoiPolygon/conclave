import fs from 'node:fs';
import path from 'node:path';
import { writeFileAtomic } from '../storage.js';
import { coverageOf, type Account, type CatalogModel } from './host.js';
import { modelStages } from './plan.js';
import { hasSeparatePools, poolLabel } from './pools.js';
import { checksFor, stageOf, tasksUsed, TRUST_TEXT, trustMeaning, type Run, type StageState } from './run.js';
import type { PoolUsage } from './usage.js';

/**
 * The pages shown in the chat through T3's html_render. Its rules: theme
 * variables only, no page background or banner, fluid width, no viewport units.
 */
export type CardKind = 'setup' | 'plan' | 'progress' | 'stop' | 'final' | 'usage';
export interface Card {
  path: string;
  title: string;
  height: number;
  do: string;
}

export interface CardInput {
  kind: CardKind;
  run: Run | null;
  accounts: Account[];
  usageOf: (account: Account, model: CatalogModel) => PoolUsage;
  usageNote: string;
  measured: boolean;
  now: Date;
  file: string;
}

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const pct = (n: number) => `${Math.round(n * 100)}%`;
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

const CSS = `
:root{--line:color-mix(in srgb,var(--foreground) 16%,transparent);--track:color-mix(in srgb,var(--foreground) 11%,transparent)}
*{box-sizing:border-box}
body{margin:0;font:14px/1.45 var(--font-sans);color:var(--foreground)}
h2{font-size:15px;line-height:1.35;font-weight:600;margin:0;letter-spacing:-.005em}
h3{font-size:12px;font-weight:500;color:var(--muted-foreground);margin:22px 0 8px}
p{margin:0}.sub{color:var(--muted-foreground);margin-top:3px;text-wrap:pretty}
.head{display:flex;gap:12px;justify-content:space-between;align-items:flex-start}
.pill{display:inline-flex;align-items:center;gap:5px;white-space:nowrap;font-size:12px;line-height:18px;padding:1px 8px;border-radius:99px;border:1px solid var(--line);color:var(--muted-foreground)}
.pill.ok{color:var(--success-foreground);border-color:color-mix(in srgb,var(--success) 45%,transparent)}
.pill.warn{color:var(--warning-foreground);border-color:color-mix(in srgb,var(--warning) 45%,transparent)}
.pill.bad{color:var(--destructive-foreground);border-color:color-mix(in srgb,var(--destructive) 45%,transparent)}
ol,ul{list-style:none;margin:0;padding:0}
.rail li{display:grid;grid-template-columns:18px minmax(0,1fr) auto;column-gap:10px;position:relative;padding:0 0 14px}
.rail li:last-child{padding-bottom:0}
.rail li:not(:last-child)::before{content:"";position:absolute;left:8.5px;top:19px;bottom:-1px;width:1px;background:var(--line)}
.rail li.opt:not(:last-child)::before{background:repeating-linear-gradient(var(--line) 0 3px,transparent 3px 6px)}
.node{width:18px;height:18px;margin-top:1px;display:grid;place-items:center}
.node svg{display:block}
.what{min-width:0}.what b{font-weight:500}
.who{color:var(--foreground)}
.why{color:var(--muted-foreground);font-size:12.5px;text-wrap:pretty}
.meta{font-size:12.5px;color:var(--muted-foreground);text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
.lab{display:inline-block;width:8px;height:8px;border-radius:2px;margin-right:6px;vertical-align:.5px}
.pools li{display:grid;grid-template-columns:minmax(0,190px) minmax(0,1fr) 104px;gap:12px;align-items:center;padding:5px 0}
.name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.name small{color:var(--muted-foreground);font-size:12px}
.bar{position:relative;height:6px;border-radius:3px;background:var(--track);overflow:hidden}
.bar i{position:absolute;inset:0 auto 0 0;background:var(--muted-foreground);opacity:.75}
.bar i.add{background:var(--primary);opacity:1}
.bar i.full{background:var(--warning);opacity:1}
.num{text-align:right;font-variant-numeric:tabular-nums;font-size:12.5px;color:var(--muted-foreground);white-space:nowrap}
.num b{font-weight:500;color:var(--foreground)}
.note{font-size:12.5px;color:var(--muted-foreground);margin-top:16px;text-wrap:pretty}
.checks li{display:grid;grid-template-columns:18px minmax(0,1fr);gap:10px;padding:4px 0}
.shots{display:flex;gap:12px;align-items:flex-start;margin-top:16px}
.shots img{display:block;border:1px solid var(--line);border-radius:var(--radius);height:auto;min-width:0}
.shots img:first-child{flex:1280 1 0;width:0}.shots img:nth-child(2){flex:369 1 0;width:0}
.cov{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:2px 20px}
.cov li{padding:4px 0}
@media(max-width:520px){.pools li{grid-template-columns:minmax(0,1fr) auto;gap:4px 12px}.pools .bar{grid-column:1/-1;grid-row:2}.rail li{grid-template-columns:18px minmax(0,1fr)}.rail .meta{grid-column:2;text-align:left}}
`;

const ICON = {
  done: '<svg width="16" height="16" viewBox="0 0 16 16" role="img" aria-label="done"><circle cx="8" cy="8" r="7" fill="var(--success)"/><path d="M4.8 8.2l2.2 2.2 4.2-4.6" fill="none" stroke="var(--background)" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  failed: '<svg width="16" height="16" viewBox="0 0 16 16" role="img" aria-label="failed"><circle cx="8" cy="8" r="7" fill="var(--destructive)"/><path d="M5.5 5.5l5 5m0-5l-5 5" stroke="var(--background)" stroke-width="1.6" stroke-linecap="round"/></svg>',
  running: '<svg width="16" height="16" viewBox="0 0 16 16" role="img" aria-label="running"><circle cx="8" cy="8" r="6.25" fill="none" stroke="var(--primary)" stroke-width="1.5"/><circle cx="8" cy="8" r="3" fill="var(--primary)"/></svg>',
  pending: '<svg width="16" height="16" viewBox="0 0 16 16" role="img" aria-label="waiting"><circle cx="8" cy="8" r="6.25" fill="none" stroke="var(--muted-foreground)" stroke-width="1.5"/></svg>',
  optional: '<svg width="16" height="16" viewBox="0 0 16 16" role="img" aria-label="only if needed"><circle cx="8" cy="8" r="6.25" fill="none" stroke="var(--muted-foreground)" stroke-width="1.5" stroke-dasharray="2.4 2.4"/></svg>',
  skipped: '<svg width="16" height="16" viewBox="0 0 16 16" role="img" aria-label="not run"><circle cx="8" cy="8" r="6.25" fill="none" stroke="var(--muted-foreground)" stroke-width="1.5"/><path d="M5.3 8h5.4" stroke="var(--muted-foreground)" stroke-width="1.5" stroke-linecap="round"/></svg>',
};

/** A stable colour per lab. The name is always written next to it. */
function labColors(accounts: Account[]): Map<string, string> {
  const labs = [...new Set(accounts.flatMap((a) => a.models.map((m) => m.lab)))].sort();
  return new Map(labs.map((l, i) => [l, `var(--chart-${(i % 6) + 1})`]));
}
const dot = (color: string | undefined) => `<span class="lab" style="background:${color ?? 'var(--muted-foreground)'}"></span>`;

function duration(from: string | null, to: string | null): string {
  if (!from || !to) return '';
  const s = Math.max(0, Math.round((Date.parse(to) - Date.parse(from)) / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
}

export function untilText(iso: string, now: Date): string {
  const minutes = Math.max(0, Math.round((Date.parse(iso) - now.getTime()) / 60_000));
  if (minutes < 60) return `in ${minutes} min`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `in ${hours} h` : `in ${Math.round(hours / 24)} days`;
}

const INDEPENDENCE: Record<string, string> = { 'cross-lab': 'another lab', 'cross-family': 'another model family', 'cross-model': 'another model', 'fresh-context': 'same model, fresh context' };

function rail(run: Run, colors: Map<string, string>, mode: 'plan' | 'live' | 'final'): { html: string; rows: number } {
  const stages = run.stages.filter((s) => {
    if (s.role === 'verify') return mode === 'plan' ? s.condition === 'always' && !s.id.startsWith('check_') : false;
    return mode !== 'final' || s.state !== 'pending';
  });
  const items = stages.map((s) => {
    const optional = s.condition === 'if-needed' && (mode === 'plan' || s.state === 'pending');
    const c = s.choice?.chosen;
    const icon = mode === 'plan' ? (optional ? ICON.optional : ICON.pending) : optional ? ICON.optional : ICON[s.state];
    if (s.role === 'verify') {
      return `<li><span class="node">${icon}</span><div class="what"><b>${esc(s.title)}</b><div class="why">Runs on this machine and uses no plan quota</div></div><span class="meta"></span></li>`;
    }
    const lines: string[] = [];
    if (c) {
      lines.push(`<div class="who">${dot(colors.get(c.lab))}${esc(c.modelLabel)}${c.effort ? ` <span class="why">${esc(c.effort)}</span>` : ''} <span class="why">on ${esc(c.nickname)}</span></div>`);
      const bits: string[] = [];
      if (mode === 'plan') bits.push(s.sameAs && s.state === 'pending' ? 'Continues with the author, who knows the work.' : (s.choice!.reason ?? ''));
      if (s.choice!.independence && mode !== 'live') bits.push(`Independence: ${INDEPENDENCE[s.choice!.independence]}.`);
      if (mode !== 'plan') bits.push(outcome(run, s));
      const text = bits.filter(Boolean).join(' ');
      if (text) lines.push(`<div class="why">${esc(text)}</div>`);
    }
    const attempt = run.attempts.filter((a) => a.stageId === s.id).at(-1);
    const meta = mode === 'plan' ? (optional ? 'only if needed' : '') : s.state === 'done' ? duration(attempt?.issuedAt ?? null, attempt?.endedAt ?? null) : s.state === 'running' ? 'working' : s.state === 'skipped' ? 'not needed' : optional ? 'only if needed' : '';
    return `<li class="${optional ? 'opt' : ''}"><span class="node">${icon}</span><div class="what"><b>${esc(s.title)}</b>${lines.join('')}</div><span class="meta">${meta}</span></li>`;
  });
  return { html: `<ol class="rail">${items.join('')}</ol>`, rows: items.length };
}

function outcome(run: Run, s: StageState): string {
  if (s.state !== 'done' || !s.result) return '';
  const r = s.result as { verdict?: string; findings?: unknown[]; winner?: string };
  if (s.role === 'critic') return r.verdict === 'approve' ? 'Approved it.' : `Asked for changes: ${plural(r.findings?.length ?? 0, 'finding')}.`;
  if (s.role === 'reviewer' || (s.role === 'synthesizer' && run.intake.playbook === 'review')) return `${plural(r.findings?.length ?? 0, 'finding')}.`;
  if (s.role === 'judge') {
    const id = run.attempts.find((a) => a.stageId === s.id && a.status === 'done')?.labels[r.winner ?? ''];
    return id ? `Preferred ${stageOf(run, id)?.title ?? id}.` : '';
  }
  const checks = checksFor(run, s.id);
  const failed = checks.filter((c) => c.status === 'failed').length;
  const passed = checks.filter((c) => c.status === 'passed').length;
  return failed + passed > 0 ? `${passed} of ${plural(passed + failed, 'local check')} passed.` : '';
}

const badge = (source: string, confidence?: string) =>
  source === 'measured' ? '<span class="pill">measured</span>' : `<span class="pill">estimated${confidence === 'learned' ? ', tuned by past limits' : ''}</span>`;

function forecast(run: Run, accounts: Account[]): { html: string; rows: number } {
  const rows = run.forecast.filter((f) => f.after - f.before > 0.0005);
  if (rows.length === 0) return { html: '', rows: 0 };
  const items = rows.map((f) => {
    const driver = accounts.find((a) => a.id === f.accountId)?.driver ?? '';
    const pool = hasSeparatePools(driver) ? ` <small>${esc(poolLabel(driver, f.poolId.split('::').at(-1)!))}</small>` : '';
    return `<li><span class="name">${esc(f.nickname)}${pool}</span><span class="bar" role="img" aria-label="${pct(f.before)} now, about ${pct(f.after)} after"><i class="add" style="width:${pct(f.after)}"></i><i style="width:${pct(f.before)};opacity:1"></i></span><span class="num">${pct(f.before)} → <b>~${pct(f.after)}</b></span></li>`;
  });
  return {
    html: `<div class="head"><h3>Expected use of each ${esc(rows[0]!.window)} limit, repairs included</h3><span style="margin-top:18px"><span class="pill">forecast${rows.every((r) => r.source === 'measured') ? ' from measured use' : ', estimated'}</span></span></div><ul class="pools">${items.join('')}</ul>`,
    rows: rows.length,
  };
}

function accountRows(input: CardInput, only?: Set<string>): { html: string; rows: number; measured: number; pools: number; asOf: string | null } {
  const colors = labColors(input.accounts);
  let measured = 0;
  let count = 0;
  let asOf: string | null = null;
  const items: string[] = [];
  for (const account of input.accounts) {
    if (only && !only.has(account.id)) continue;
    if (!account.usable) {
      items.push(`<li><span class="name" style="opacity:.6">${esc(account.nickname)}</span><span class="why">${esc(account.unusableReason)}</span><span class="num">unavailable</span></li>`);
      continue;
    }
    const pools = new Map<string, { usage: PoolUsage; labs: Set<string>; key: string }>();
    for (const m of account.models) {
      const u = input.usageOf(account, m);
      const p = pools.get(u.poolId) ?? { usage: u, labs: new Set(), key: m.poolKey };
      if (u.used > p.usage.used) p.usage = u;
      p.labs.add(m.lab);
      pools.set(u.poolId, p);
    }
    for (const { usage, labs, key } of pools.values()) {
      count++;
      if (usage.source === 'measured') measured++;
      if (usage.reading && (!asOf || usage.reading.at < asOf)) asOf = usage.reading.at;
      const separate = hasSeparatePools(account.driver) ? ` <small>${esc(poolLabel(account.driver, key))}</small>` : '';
      const dots = [...labs].sort().map((l) => `<span title="${esc(l)}">${dot(colors.get(l))}</span>`).join('');
      const state = usage.cooldownUntil ? `limit, ${usage.cooldownKnown ? 'resets' : 'retry'} ${untilText(usage.cooldownUntil, input.now)}` : `<b>${pct(usage.used)}</b> ${usage.source === 'measured' ? 'used' : 'est.'}`;
      items.push(`<li><span class="name">${dots}${esc(account.nickname)}${separate}</span><span class="bar" role="img" aria-label="${pct(usage.used)} used"><i class="${usage.cooldownUntil || usage.used > 0.9 ? 'full' : ''}" style="width:${usage.cooldownUntil ? '100%' : pct(usage.used)}"></i></span><span class="num">${state}</span></li>`);
    }
  }
  return { html: `<ul class="pools">${items.join('')}</ul>`, rows: items.length, measured, pools: count, asOf };
}

function coverage(accounts: Account[]): { html: string; rows: number } {
  const colors = labColors(accounts);
  const rows = coverageOf(accounts.filter((a) => a.usable));
  return {
    html: `<ul class="cov">${rows.map((r) => `<li>${dot(colors.get(r.lab))}${esc(r.lab)} <span class="why">${plural(r.via.length, r.via.length === 1 ? 'account' : 'pool')}</span></li>`).join('')}</ul>`,
    rows: rows.length,
  };
}

function usageLine(input: CardInput, asOf: string | null, mixed: boolean): string {
  return input.measured && asOf
    ? `Measured numbers come from T3 Code, which asks the providers (oldest reading ${new Date(asOf).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}).${mixed ? ' "est." is a guess: no reading, or work done here since the last one.' : ''}`
    : `Usage is estimated from what Conclave has run. Other use of these accounts is not visible. ${input.usageNote}`;
}

function radarLine(run: Run | null, now: Date): string {
  if (!run) return '';
  if (!run.radar) return 'No benchmark data was available, so models were chosen by availability alone.';
  const days = Math.floor((now.getTime() - Date.parse(run.radar.generatedAt)) / 86_400_000);
  return `Models chosen from ${plural(run.radar.sources, 'public benchmark source')}, updated ${days <= 0 ? 'today' : `${plural(days, 'day')} ago`}.`;
}

export function renderCard(input: CardInput): { title: string; html: string; height: number } {
  const { run, now } = input;
  const colors = labColors(input.accounts);
  const parts: string[] = [];
  let height = 30;
  const add = (html: string, px: number) => {
    if (!html) return;
    parts.push(html);
    height += px;
  };
  let title = 'Council';

  if (input.kind === 'setup' || input.kind === 'usage') {
    title = input.kind === 'setup' ? 'Your accounts' : 'Account usage';
    const rows = accountRows(input);
    const cov = coverage(input.accounts);
    const labs = coverageOf(input.accounts.filter((a) => a.usable)).filter((r) => r.lab !== 'Unknown').length;
    add(`<div class="head"><div><h2>${plural(input.accounts.filter((a) => a.usable).length, 'account')} found, ${plural(labs, 'lab')} within reach</h2>${input.kind === 'setup' ? '<p class="sub">Choose below. Accounts you leave out are never used.</p>' : ''}</div>${rows.measured > 0 && rows.measured < rows.pools ? '<span class="pill">partly measured</span>' : badge(rows.measured > 0 ? 'measured' : 'estimated')}</div>`, 48);
    add(`<div style="margin-top:14px">${rows.html}</div>`, 14 + rows.rows * 31);
    add(`<h3>Labs</h3>${cov.html}`, 50 + Math.ceil(cov.rows / 3) * 28);
    add(`<p class="note">${esc(usageLine(input, rows.asOf, rows.measured < rows.pools))}</p>`, 56);
  } else if (run) {
    const stages = modelStages(run.stages) as StageState[];
    const always = stages.filter((s) => s.condition === 'always').length;
    const mode = run.mode ? run.mode[0]!.toUpperCase() + run.mode.slice(1) : '';
    if (input.kind === 'plan') {
      title = `${mode} plan`;
      const most = Math.min(run.budget, stages.length);
      add(`<div class="head"><div><h2>${mode} council, ${always === most ? plural(always, 'child task') : `${always} to ${most} child tasks`}</h2>${run.modeWhy || run.strategy === 'spread' ? `<p class="sub">${esc([run.modeWhy, run.strategy === 'spread' ? 'Usage is spread across accounts.' : ''].filter(Boolean).join(' '))}</p>` : ''}</div><span class="pill">${esc(run.intake.playbook)}</span></div>`, 50);
      const r = rail(run, colors, 'plan');
      add(`<div style="margin-top:18px">${r.html}</div>`, 18 + r.rows * 74);
      const f = forecast(run, input.accounts);
      add(f.html, 48 + f.rows * 31);
      add(`<p class="note">${esc(radarLine(run, now))} ${esc(usageLine(input, run.forecast.map((f) => f.asOf).filter((x) => x !== null).sort()[0] ?? null, run.forecast.some((f) => f.source !== 'measured')))}</p>`, 74);
    } else if (input.kind === 'progress') {
      title = 'Council progress';
      const done = stages.filter((s) => s.state === 'done').length;
      add(`<div class="head"><h2>${done} of ${always} stages done</h2><span class="pill">${plural(tasksUsed(run), 'child task')} started</span></div>`, 30);
      const r = rail(run, colors, 'live');
      add(`<div style="margin-top:18px">${r.html}</div>`, 18 + r.rows * 58);
    } else if (input.kind === 'stop') {
      title = 'Council paused';
      const stop = run.stop!;
      const done = stages.filter((s) => s.state === 'done').length;
      add(`<div class="head"><div><h2>${esc(stop.headline)}</h2><p class="sub">${esc(stop.detail)}</p></div><span class="pill warn">paused</span></div>`, 70);
      const facts: string[] = [`${done} of ${always} stages are saved.`];
      if (stop.resumeAt) facts.push(stop.resumeKnown ? `The limit resets ${untilText(stop.resumeAt, now)}.` : `The provider gave no reset time. A retry makes sense ${untilText(stop.resumeAt, now)}.`);
      if (stop.before !== null && stop.after !== null) {
        const d = stop.after - stop.before;
        facts.push(Math.abs(d) < 0.05 ? 'Other approved accounts can finish it at about the same expected quality.' : `Finishing on other approved accounts changes the expected benchmark quality of the open stages from ${stop.before.toFixed(0)} to ${stop.after.toFixed(0)} (estimate).`);
      }
      add(`<p style="margin-top:12px">${facts.map(esc).join(' ')}</p>`, 54);
      const r = rail(run, colors, 'live');
      add(`<div style="margin-top:18px">${r.html}</div>`, 18 + r.rows * 58);
    } else {
      title = 'Council result';
      const f = run.final!;
      const cls = { verified: 'ok', checked: 'ok', reviewed: '', unverified: 'warn', issues: 'bad' }[f.trust];
      const { label } = TRUST_TEXT[f.trust];
      const said = trustMeaning(run);
      const meaning = esc(`${said[0]!.toUpperCase()}${said.slice(1)}.`);
      add(`<div class="head"><div><h2>${meaning}</h2><p class="sub">${mode} council, ${plural(tasksUsed(run), 'child task')}, ${duration(run.createdAt, run.updatedAt)}${f.partial ? '. Partial run.' : ''}</p></div><span class="pill ${cls}">${label}</span></div>`, 50);
      const checks = f.stageId ? checksFor(run, f.stageId) : [];
      if (checks.length > 0) {
        const order = { failed: 0, passed: 1, skipped: 2 };
        const list = [...checks].sort((a, b) => order[a.status] - order[b.status]);
        add(
          `<h3>Local checks</h3><ul class="checks">${list.map((c) => `<li><span class="node">${c.status === 'passed' ? ICON.done : c.status === 'failed' ? ICON.failed : ICON.skipped}</span><div class="what"><b>${esc(c.name)}</b>${c.status === 'skipped' ? ' <span class="why">not run</span>' : ''}<div class="why">${esc(c.summary.length > 220 ? `${c.summary.slice(0, 217)}…` : c.summary)}</div></div></li>`).join('')}</ul>`,
          44 + list.length * 52,
        );
        const shots = shotPair(checks);
        if (shots) add(`<div class="shots"><img src="${esc(shots[0])}" alt="The result on a desktop screen"><img src="${esc(shots[1])}" alt="The result on a phone"></div>`, 380);
      }
      const r = rail(run, colors, 'final');
      add(`<h3>Who did what</h3>${r.html}`, 44 + r.rows * 64);
      const spent = new Map<string, number>();
      for (const a of run.attempts) spent.set(a.target.nickname, (spent.get(a.target.nickname) ?? 0) + 1);
      add(`<p class="note">Child tasks by account: ${[...spent].map(([n, c]) => `${esc(n)} ×${c}`).join(', ')}. ${esc(radarLine(run, now))}</p>`, 56);
    }
  }
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${esc(title)}</title><style>${CSS}</style></head><body>${parts.join('')}</body></html>`;
  return { title, html, height: Math.min(2000, Math.max(120, height)) };
}

function shotPair(checks: Array<{ artifacts: string[] }>): [string, string] | null {
  const dir = checks.flatMap((c) => c.artifacts).map((a) => path.dirname(a))[0];
  if (!dir) return null;
  const pair: [string, string] = [path.join(dir, 'desktop.jpg'), path.join(dir, 'mobile.jpg')];
  return pair.every((p) => fs.existsSync(p)) ? pair : null;
}

export function writeCard(input: CardInput): Card {
  const { title, html, height } = renderCard(input);
  writeFileAtomic(input.file, html);
  return { path: input.file, title, height, do: 'Show this first: call html_render with path, title and height. If that tool is missing, skip it.' };
}
