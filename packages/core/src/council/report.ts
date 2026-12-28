import { loadCatalog } from './prefs.js';
import { renderCard } from './cards.js';
import { TRUST_TEXT } from './machine.js';
import { checksFor, type Run } from './run.js';
import { loadUsage, poolUsage } from './usage.js';

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** A single HTML file with the whole trace of a run, readable outside T3. */
export function runReport(run: Run, home?: string): string {
  const accounts = loadCatalog(home)?.accounts ?? [];
  const state = loadUsage(home);
  const now = new Date();
  const part = (kind: 'plan' | 'final') => {
    const { html } = renderCard({ kind, run, accounts, usageOf: (account, model) => poolUsage({ state, measured: null, account, model, now }), usageNote: '', measured: false, now, file: '' });
    return html.match(/<body>([\s\S]*)<\/body>/)![1]!;
  };
  const css = renderCard({ kind: 'usage', run: null, accounts: [], usageOf: () => { throw new Error('unused'); }, usageNote: '', measured: false, now, file: '' }).html.match(/<style>([\s\S]*?)<\/style>/)![1]!;
  const rows = run.attempts
    .map((a) => `<tr><td>${esc(a.id)}</td><td>${esc(a.target.modelLabel)}${a.target.effort ? ` (${esc(a.target.effort)})` : ''}</td><td>${esc(a.target.nickname)}</td><td>${esc(a.status)}${a.failure ? `: ${esc(a.failure.kind)}` : ''}</td><td>${esc(a.issuedAt.slice(11, 19))}</td></tr>`)
    .join('');
  const checks = run.final?.stageId ? checksFor(run, run.final.stageId).length : 0;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Conclave run ${esc(run.id)}</title><style>
:root{--background:#fff;--foreground:#18181b;--muted:#ececef;--muted-foreground:#62626b;--card:#fff;--border:#dcdce1;--primary:#2563eb;--success:#15803d;--success-foreground:#15803d;--warning:#a16207;--warning-foreground:#a16207;--destructive:#b91c1c;--destructive-foreground:#b91c1c;--chart-1:#2563eb;--chart-2:#c2410c;--chart-3:#0f766e;--chart-4:#7e22ce;--chart-5:#a16207;--chart-6:#be185d;--radius:8px;--font-sans:system-ui,sans-serif;--font-mono:ui-monospace,monospace}
@media(prefers-color-scheme:dark){:root{--background:#141416;--foreground:#ededf0;--muted:#2b2b30;--muted-foreground:#a0a0aa;--border:#34343a;--primary:#7aa2ff;--success:#4ade80;--success-foreground:#4ade80;--warning:#facc15;--warning-foreground:#facc15;--destructive:#f87171;--destructive-foreground:#f87171;--chart-1:#7aa2ff;--chart-2:#fb923c;--chart-3:#2dd4bf;--chart-4:#c084fc;--chart-5:#facc15;--chart-6:#f472b6}}
${css}
body{background:var(--background);max-width:760px;margin:0 auto;padding:40px 16px}section{margin-bottom:44px}h1{font-size:20px;margin:0 0 6px}pre{white-space:pre-wrap;font:13px/1.5 var(--font-mono);margin:0 0 32px}table{width:100%;border-collapse:collapse;font-size:13px}td,th{text-align:left;padding:6px 10px 6px 0;border-bottom:1px solid var(--border);vertical-align:top}.wide{overflow-x:auto}
</style></head><body><h1>Council run ${esc(run.id)}</h1><p class="sub">${esc(run.createdAt.slice(0, 16).replace('T', ' '))} UTC, ${esc(run.status)}${run.final ? `, ${esc(TRUST_TEXT[run.final.trust].label.toLowerCase())}` : ''}, ${checks} local checks</p><h3>Request</h3><pre>${esc(run.prompt)}</pre>
${run.final && run.attempts.length > 0 ? `<section>${part('final')}</section>` : ''}${run.stages.length > 0 ? `<section>${part('plan')}</section>` : ''}
<h3>Child tasks</h3><div class="wide"><table><thead><tr><th>Task</th><th>Model</th><th>Account</th><th>Outcome</th><th>Started (UTC)</th></tr></thead><tbody>${rows}</tbody></table></div>${run.notes.length ? `<h3>Notes</h3><ul>${run.notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}</body></html>`;
}
