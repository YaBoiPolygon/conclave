/**
 * Builds docs/media from the synthetic demo: README stills and the replay GIF.
 * Needs a Chromium and ffmpeg.
 *
 *   npx tsx scripts/demo.ts tmp/cards && npx tsx scripts/shoot.ts tmp/cards tmp/shots && npx tsx scripts/media.ts tmp/shots docs/media
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { findBrowser } from '../packages/core/src/council/verify.js';

const [shots = 'tmp/shots', out = 'docs/media'] = process.argv.slice(2);
fs.mkdirSync(out, { recursive: true });
for (const [name, as] of [['plan', 'plan'], ['final', 'final'], ['stop', 'limit'], ['setup', 'accounts']] as const)
  for (const theme of ['light', 'dark']) fs.copyFileSync(path.join(shots, `${name}-${theme}-728.png`), path.join(out, `${as}-${theme}.png`));

const uri = (n: string) => `data:image/png;base64,${fs.readFileSync(path.join(shots, `${n}-dark-728.png`)).toString('base64')}`;
const REQUEST = '/conclave build me a tip calculator page that splits the bill';
const cards = ['setup', 'plan', 'final'];
const html = `<!doctype html><style>
*{box-sizing:border-box}body{margin:0;width:800px;height:640px;background:#0a0a0a;color:#f5f5f5;font:15px/1.5 -apple-system,"Segoe UI",system-ui,sans-serif;overflow:hidden}
#log{position:absolute;inset:0 0 40px;overflow:hidden;padding:20px 36px}
.me{margin-left:auto;width:fit-content;background:#1c1c1c;border-radius:14px;padding:10px 16px;min-height:42px;margin-bottom:18px}
img{display:none;width:728px;margin-bottom:14px}
footer{position:absolute;inset:auto 0 0;height:40px;padding:10px 36px;color:#9a9a9a;font-size:13px;border-top:1px solid #222;background:#0a0a0a}
</style><div id="log"><div class="me" id="me"></div>${cards.map((c) => `<img id="${c}" src="${uri(c)}">`).join('')}</div>
<footer>Replay with made-up accounts and canned answers. The cards and browser checks are real.</footer>`;

const found = await findBrowser();
if (!found) throw new Error('No browser found.');
const browser = await chromium.launch({ executablePath: found.path, env: { ...(process.env as Record<string, string>), TMPDIR: '/tmp' }, args: ['--disable-gpu'] });
const page = await browser.newPage({ viewport: { width: 800, height: 640 } });
await page.setContent(html);
const dir = fs.mkdtempSync(path.join(path.dirname(path.resolve(shots)), 'frames-'));
const list: string[] = [];
const snap = async (seconds: number) => {
  const file = path.join(dir, `${String(list.length).padStart(3, '0')}.png`);
  await page.screenshot({ path: file });
  list.push(`file '${file}'\nduration ${seconds}`);
};
const run = (code: string) => page.evaluate(code);
for (let i = 9; i <= REQUEST.length; i += 7) {
  await run(`document.getElementById('me').textContent = ${JSON.stringify(REQUEST.slice(0, i))}`);
  await snap(0.12);
}
await run(`document.getElementById('me').textContent = ${JSON.stringify(REQUEST)}`);
await snap(0.8);
for (const card of cards) {
  const end = Number(await run(`(() => { const l = document.getElementById('log'), c = document.getElementById('${card}'); c.style.display = 'block'; return Math.max(0, Math.min(c.offsetTop - 14, l.scrollHeight - l.clientHeight)); })()`));
  const start = Number(await run(`document.getElementById('log').scrollTop`));
  for (let i = 1; i <= 6; i++) {
    await run(`document.getElementById('log').scrollTop = ${start + (end - start) * (1 - (1 - i / 6) ** 3)}`);
    await snap(i === 6 ? 2.6 : 0.05);
  }
  // Cards taller than the window: move on to their lower half.
  const low = Number(await run(`(() => { const l = document.getElementById('log'); return l.scrollHeight - l.clientHeight; })()`));
  if (low > end + 40) {
    for (let i = 1; i <= 6; i++) {
      await run(`document.getElementById('log').scrollTop = ${end + (low - end) * (1 - (1 - i / 6) ** 3)}`);
      await snap(i === 6 ? (card === 'final' ? 4 : 1.6) : 0.05);
    }
  }
}
await browser.close();
fs.writeFileSync(path.join(dir, 'list.txt'), `${list.join('\n')}\nfile '${path.join(dir, `${String(list.length - 1).padStart(3, '0')}.png`)}'\n`);
execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', path.join(dir, 'list.txt'), '-vf', 'fps=20,split[a][b];[a]palettegen=max_colors=96[p];[b][p]paletteuse=dither=none:diff_mode=rectangle', path.join(dir, 'run.gif')]);
// Only a finished file replaces the old one.
fs.copyFileSync(path.join(dir, 'run.gif'), path.join(out, 'run.gif'));
fs.rmSync(dir, { recursive: true });
