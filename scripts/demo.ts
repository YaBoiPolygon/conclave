/**
 * Renders every card from a simulated run with invented accounts, for looking
 * at designs and for docs/media. Child results are canned; the browser checks
 * in the "final" card are real.
 *
 *   npx tsx scripts/demo.ts <output folder>
 */
import fs from 'node:fs';
import path from 'node:path';
import { FakeHost, revise, USERS } from '../packages/core/test/fake-host.js';
import { recordLimitHit, recordSpend, updateUsage, type Action } from '../packages/core/src/index.js';

const only = process.argv.slice(3);
const out = path.resolve(process.argv[2] ?? 'demo-out');
fs.mkdirSync(out, { recursive: true });
const PAGE = fs.readFileSync(new URL('./demo-page.html', import.meta.url), 'utf8');

async function scene(name: string, options: { request: string; seed?: boolean; limit?: string; answers?: FakeHost['answers']; real?: boolean; until?: (a: Action) => boolean }) {
  if (only.length > 0 && !only.includes(name)) return;
  const h = new FakeHost(USERS.threeLabs, options.real ? { verifyStage: undefined, checkWaitMs: 60_000 } : {});
  const now = new Date(h.clock);
  if (options.seed !== false) {
    await updateUsage(h.home, (s) => {
      const spend = (poolId: string, driver: string, units: number) => recordSpend(s, { poolId, units, runId: 'demo', driver, now });
      spend('claudeAgent_work::main', 'claudeAgent', 21);
      spend('claudeAgent_home::main', 'claudeAgent', 5);
      spend('codex_1::main', 'codex', 14);
      spend('codex_2::main', 'codex', 3);
      spend('agy_one::gemini', 'antigravity', 9);
      if (name === 'setup') recordLimitHit(s, { poolId: 'agy_two::partner', driver: 'antigravity', resetAt: new Date(h.clock + 3 * 3_600_000).toISOString(), reason: 'demo', now });
    });
  }
  h.answers = options.answers ?? {};
  h.child = (stage, brief, call) => {
    if (options.limit && call.stage === options.limit) return "You've hit your session limit · resets 5:20pm (Europe/Berlin)";
    if (/^(?:draft|repair|synthesis)/.test(stage) && brief.includes('index.html')) {
      const dir = brief.match(/Work only inside (\S+)\. /)![1]!;
      fs.writeFileSync(path.join(dir, 'index.html'), stage.startsWith('draft') ? PAGE.replace('people > 0', 'true') : PAGE);
      return {
        summary: 'A tip calculator with bill, tip and people fields that updates as you type and works by keyboard.',
        noFiles: true,
        acceptance: [{ do: 'fill', label: 'Bill', value: '80' }, { do: 'expect-text', text: '$92.00' }],
      };
    }
    if (stage === 'critique') return { ...revise(), findings: [{ severity: 'high', title: 'Zero people divides by zero', detail: 'The per-person amount shows Infinity.', fix: 'Guard it.' }], acceptance: [{ do: 'fill', label: 'People', value: '0' }, { do: 'expect-no-text', text: 'Infinity' }, { do: 'fill', label: 'Bill', value: '100' }, { do: 'fill', label: 'Tip, percent', value: '10' }, { do: 'fill', label: 'People', value: '4' }, { do: 'expect-text', text: '$27.50' }] };
    return null;
  };
  const end = await h.follow(await h.start({ request: options.request }), options.until);
  const last = h.cards.at(-1)!;
  let html = fs.readFileSync(last, 'utf8').replaceAll(' (synthetic fixture)', '');
  for (const [i, img] of [...html.matchAll(/<img src="([^"]+)"/g)].map((m) => m[1]!).entries()) {
    const to = path.join(out, `${name}-${i}.jpg`);
    fs.copyFileSync(img, to);
    html = html.replace(img, to);
  }
  fs.writeFileSync(path.join(out, `${name}.html`), html);
  console.log(name, end.type, path.basename(last), 'given height', end.card?.height);
  h.dispose();
}

const page = 'build a tip calculator page';
await scene('setup', { request: page, until: (a) => a.type === 'ask' });
await scene('plan', { request: page, until: (a) => a.type === 'delegate' });
await scene('plan-max', { request: `max ${page}`, until: (a) => a.type === 'ask' && a.questions[0]!.id === 'confirm' });
await scene('progress', { request: `max ${page}`, until: (a) => a.card?.title === 'Council progress' });
await scene('stop', { request: page, limit: 'critique', until: (a) => a.type === 'ask' && a.questions[0]!.id === 'next' });
await scene('final', { request: page, real: true });
