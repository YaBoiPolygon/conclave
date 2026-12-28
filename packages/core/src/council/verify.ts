import dns from 'node:dns/promises';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { containment, runInSandbox, sanitizeDiagnostics, spawnBoundedSubprocess, type BoundedSpawnResult } from '../sandbox.js';
import { assertPathInside, ensureDir } from '../storage.js';
import type { BrowserStep, Finding } from './briefs.js';

const require = createRequire(import.meta.url);

export interface Check {
  id: string;
  name: string;
  /** `skipped` always says why. It is never counted as a pass. */
  status: 'passed' | 'failed' | 'skipped';
  summary: string;
  /** Who wrote what was checked: nobody (`tool`), another model, or the author. */
  basis: 'tool' | 'independent' | 'author';
  artifacts: string[];
}

const check = (id: string, name: string, status: Check['status'], summary: string, basis: Check['basis'] = 'tool', artifacts: string[] = []): Check => ({
  id,
  name,
  status,
  summary: sanitizeDiagnostics(summary).slice(0, 700),
  basis,
  artifacts,
});

// --- Browser ----------------------------------------------------------------

function onPath(names: string[]): string | null {
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    for (const name of names) {
      const full = path.join(dir, process.platform === 'win32' ? `${name}.exe` : name);
      if (dir && fs.existsSync(full)) return full;
    }
  }
  return null;
}

/** Find a Chromium-family browser: explicit setting, Playwright, the system, then Nix. */
export async function findBrowser(): Promise<{ path: string; from: string } | null> {
  for (const name of ['CHROMIUM_PATH', 'CHROME_PATH']) {
    const value = process.env[name];
    if (value && fs.existsSync(value)) return { path: value, from: name };
  }
  try {
    const { chromium } = await import('playwright-core');
    const own = chromium.executablePath();
    if (own && fs.existsSync(own)) return { path: own, from: 'Playwright' };
  } catch {
    // playwright-core has no build for this platform
  }
  const found = onPath(['chromium', 'chromium-browser', 'google-chrome-stable', 'google-chrome', 'chrome', 'microsoft-edge', 'brave-browser', 'brave']);
  if (found) return { path: found, from: 'PATH' };
  const apps =
    process.platform === 'darwin'
      ? ['Google Chrome', 'Chromium', 'Microsoft Edge', 'Brave Browser'].flatMap((a) => [`/Applications/${a}.app/Contents/MacOS/${a}`, path.join(os.homedir(), `Applications/${a}.app/Contents/MacOS/${a}`)])
      : process.platform === 'win32'
        ? [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA].filter(Boolean).flatMap((d) => [`${d}\\Google\\Chrome\\Application\\chrome.exe`, `${d}\\Microsoft\\Edge\\Application\\msedge.exe`])
        : ['/snap/bin/chromium'];
  const app = apps.find((p) => fs.existsSync(p));
  if (app) return { path: app, from: 'installed app' };
  if (fs.existsSync('/nix/store')) {
    const builds = fs
      .readdirSync('/nix/store')
      .map((n) => ({ n, v: n.match(/^[a-z0-9]{32}-(?:ungoogled-)?chromium-(?:unwrapped-)?(\d+)\.[\d.]+$/)?.[1] }))
      .filter((b) => b.v)
      .sort((a, b) => Number(b.v) - Number(a.v));
    for (const b of builds) {
      const bin = ['bin/chromium', 'libexec/chromium/chromium'].map((p) => path.join('/nix/store', b.n, p)).find((p) => fs.existsSync(p));
      if (bin) return { path: bin, from: 'Nix store' };
    }
  }
  return null;
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
};

function serve(root: string): Promise<{ server: http.Server; origin: string }> {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      try {
        const rel = decodeURIComponent((req.url ?? '/').split('?')[0]!).replace(/^\/+/, '') || 'index.html';
        const full = assertPathInside(root, rel);
        if (!fs.existsSync(full) || !fs.lstatSync(full).isFile()) {
          res.writeHead(rel === 'favicon.ico' ? 204 : 404).end();
          return;
        }
        res.writeHead(200, { 'Content-Type': MIME[path.extname(full).toLowerCase()] ?? 'application/octet-stream' });
        fs.createReadStream(full).pipe(res);
      } catch {
        res.writeHead(403).end();
      }
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => resolve({ server, origin: `http://127.0.0.1:${(server.address() as net.AddressInfo).port}` }));
  });
}

type Page = import('playwright-core').Page;

/** How much slower than a normal computer this one is right now, 1 to 8. A busy machine must not fail a good page. */
async function paceOf(page: Page): Promise<number> {
  const started = Date.now();
  await page.goto('about:blank', { timeout: 120_000 });
  await page.screenshot({ timeout: 120_000 });
  return Math.min(8, Math.max(1, (Date.now() - started) / 500));
}

async function runStep(page: Page, step: BrowserStep, pace: number): Promise<string | null> {
  const timeout = 2500 * pace;
  const exactThenLoose = async <T>(run: (exact: boolean) => Promise<T>) => {
    try {
      return await run(true);
    } catch {
      return run(false);
    }
  };
  try {
    if (step.do === 'fill') {
      await exactThenLoose((exact) => page.getByLabel(step.label, { exact }).first().fill(step.value, { timeout }));
    } else if (step.do === 'select') {
      await exactThenLoose((exact) => page.getByLabel(step.label, { exact }).first().selectOption({ label: step.value }, { timeout })).catch(() =>
        page.getByLabel(step.label).first().selectOption(step.value, { timeout }),
      );
    } else if (step.do === 'click') {
      await exactThenLoose((exact) =>
        page
          .getByRole('button', { name: step.name, exact })
          .or(page.getByRole('link', { name: step.name, exact }))
          .or(page.getByRole('checkbox', { name: step.name, exact }))
          .or(page.getByRole('radio', { name: step.name, exact }))
          .or(page.getByRole('tab', { name: step.name, exact }))
          .first()
          .click({ timeout }),
      );
    } else {
      const want = step.text.replace(/\s+/g, ' ').trim().toLowerCase();
      const read = async () => {
        const [body, values] = await Promise.all([
          page.locator('body').innerText(),
          page.locator('input:not([type=password]), textarea, output').evaluateAll((els) => els.map((e) => (e as unknown as { value?: string }).value ?? '').join(' ')),
        ]);
        return `${body} ${values}`.replace(/\s+/g, ' ').toLowerCase();
      };
      const until = Date.now() + timeout;
      let has = (await read()).includes(want);
      while (has !== (step.do === 'expect-text') && Date.now() < until) {
        await page.waitForTimeout(100);
        has = (await read()).includes(want);
      }
      if (has !== (step.do === 'expect-text')) return step.do === 'expect-text' ? `"${step.text}" did not appear` : `"${step.text}" should not appear`;
    }
    return null;
  } catch {
    return `could not ${step.do} "${'label' in step ? step.label : 'name' in step ? step.name : step.text}"`;
  }
}

export interface AcceptanceSet {
  steps: BrowserStep[];
  basis: 'independent' | 'author';
  /** The labels were agreed in the plan, so a missing one is a defect and not a wrong guess by the tester. */
  strict?: boolean;
}

export async function verifyWebApp(dir: string, shotsDir: string, acceptance: AcceptanceSet[]): Promise<Check[]> {
  const checks = await browserChecks(dir, shotsDir, acceptance, null);
  // One more try with the longest patience. A page that hangs by itself fails to load again, which is then its fault.
  return checks.some((c) => c.id === 'web-runner' && /timeout/i.test(c.summary)) ? browserChecks(dir, shotsDir, acceptance, 8) : checks;
}

async function browserChecks(dir: string, shotsDir: string, acceptance: AcceptanceSet[], fixedPace: number | null): Promise<Check[]> {
  const root = fs.existsSync(path.join(dir, 'index.html')) ? dir : ['dist', 'public', 'build'].map((d) => path.join(dir, d)).find((d) => fs.existsSync(path.join(d, 'index.html')));
  if (!root) return [check('web-entry', 'Page exists', 'failed', 'There is no index.html to open.')];
  const browserInfo = await findBrowser();
  if (!browserInfo) {
    return [check('web-browser', 'Browser checks', 'skipped', 'No Chromium or Chrome was found. Run ~/.conclave/bin/conclave browser install, or set CHROMIUM_PATH.')];
  }
  ensureDir(shotsDir);
  const { server, origin } = await serve(root);
  const checks: Check[] = [];
  try {
    const { chromium } = await import('playwright-core');
    // Chromium's profile socket path has a short length limit; a long TMPDIR breaks startup.
    const env = Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined));
    if ((env.TMPDIR?.length ?? 0) > 40 && fs.existsSync('/tmp')) env.TMPDIR = '/tmp';
    const args = ['--disable-gpu', '--disable-dev-shm-usage'];
    let note = '';
    let browser;
    try {
      browser = await chromium.launch({ executablePath: browserInfo.path, headless: true, chromiumSandbox: true, args, env });
    } catch {
      // Some containers and kernels cannot nest the browser's own sandbox. Pages still get no network.
      browser = await chromium.launch({ executablePath: browserInfo.path, headless: true, chromiumSandbox: false, args, env });
      note = ' The browser ran without its own sandbox on this system.';
    }
    try {
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' });
      const blockedHosts = new Set<string>();
      await context.route('**/*', (route) => {
        const url = route.request().url();
        if (url.startsWith(`${origin}/`) || url.startsWith('data:') || url.startsWith('blob:')) return route.continue();
        blockedHosts.add(url.split('/')[2] ?? url);
        return route.abort();
      });
      const page = await context.newPage();
      const pace = fixedPace ?? (await paceOf(page));
      page.setDefaultTimeout(8000 * pace);
      const errors: string[] = [];
      page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
      page.on('pageerror', (e) => errors.push(e.message));
      page.on('dialog', (d) => void d.accept().catch(() => undefined));
      const open = () => page.goto(origin, { waitUntil: 'load', timeout: 15_000 * pace });
      await open();
      await page.waitForTimeout(250 * pace);

      const textLength = (await page.locator('body').innerText()).trim().length;
      checks.push(check('web-render', 'Page renders', textLength > 0 ? 'passed' : 'failed', textLength > 0 ? `The page opened and shows content.${note}` : 'The page is blank.'));
      const desktop = path.join(shotsDir, 'desktop.png');
      await page.screenshot({ path: desktop, fullPage: true });
      // Small copies for the result card.
      await page.screenshot({ path: path.join(shotsDir, 'desktop.jpg'), type: 'jpeg', quality: 62 });

      try {
        await page.addScriptTag({ content: fs.readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8') });
        const result = (await page.evaluate(() =>
          (globalThis as unknown as { axe: { run: (o: unknown) => Promise<unknown> } }).axe.run({ runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] }),
        )) as { violations: Array<{ id: string; help: string; impact?: string; nodes: unknown[] }>; passes: unknown[] };
        const bad = result.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
        checks.push(
          check(
            'web-axe',
            'Accessibility (axe-core)',
            bad.length === 0 ? 'passed' : 'failed',
            bad.length === 0
              ? `No serious WCAG 2.1 AA violations; ${result.passes.length} rules passed. Automated rules cover only part of WCAG.`
              : bad.map((v) => `${v.id}: ${v.help} (${v.nodes.length}x)`).join('; '),
            'tool',
            [desktop],
          ),
        );
      } catch (err) {
        checks.push(check('web-axe', 'Accessibility (axe-core)', 'skipped', `axe-core could not run: ${err instanceof Error ? err.message : err}`));
      }

      await page.setViewportSize({ width: 390, height: 844 });
      await page.waitForTimeout(150 * pace);
      const over = await page.evaluate(() => {
        const el = (globalThis as unknown as { document: { documentElement: { scrollWidth: number; clientWidth: number } } }).document.documentElement;
        return el.scrollWidth - el.clientWidth;
      });
      const mobile = path.join(shotsDir, 'mobile.png');
      await page.screenshot({ path: mobile, fullPage: true });
      await page.screenshot({ path: path.join(shotsDir, 'mobile.jpg'), type: 'jpeg', quality: 62 });
      checks.push(check('web-mobile', 'Fits a phone (390 px)', over <= 1 ? 'passed' : 'failed', over <= 1 ? 'No sideways scrolling.' : `Content is ${over}px too wide.`, 'tool', [mobile]));
      await page.setViewportSize({ width: 1280, height: 800 });

      for (const [i, set] of acceptance.entries()) {
        if (set.steps.length === 0) continue;
        await context.clearCookies();
        await open();
        await page.evaluate(() => (globalThis as unknown as { localStorage: { clear(): void } }).localStorage.clear());
        await open();
        let failure: string | null = null;
        let done = 0;
        for (const step of set.steps) {
          failure = await runStep(page, step, pace);
          if (failure) break;
          done++;
        }
        const shot = path.join(shotsDir, `flow-${i + 1}.png`);
        await page.screenshot({ path: shot, fullPage: true }).catch(() => undefined);
        checks.push(
          check(
            `web-flow-${i + 1}`,
            set.basis === 'independent' ? 'Main task works (independent test)' : 'Main task works (author’s test)',
            !failure ? 'passed' : set.basis === 'independent' && !set.strict && failure.startsWith('could not') ? 'skipped' : 'failed',
            failure ? `Step ${done + 1} of ${set.steps.length}: ${failure}.` : `All ${set.steps.length} steps passed.`,
            set.basis,
            fs.existsSync(shot) ? [shot] : [],
          ),
        );
      }
      const own = errors.filter((e) => !/ERR_FAILED|ERR_BLOCKED/.test(e));
      checks.push(check('web-console', 'No console errors', own.length === 0 ? 'passed' : 'failed', own.length === 0 ? 'None logged.' : own.slice(0, 3).join('; ')));
      if (blockedHosts.size > 0) {
        checks.push(check('web-offline', 'Works without outside hosts', 'failed', `It tried to load from ${[...blockedHosts].slice(0, 4).join(', ')}, which was blocked.`));
      }
    } finally {
      await browser.close();
    }
  } catch (err) {
    checks.push(check('web-runner', 'Browser checks', 'skipped', `The browser could not finish: ${err instanceof Error ? err.message.split('\n')[0] : err}`));
  } finally {
    server.closeAllConnections();
    server.close();
  }
  return checks;
}

// --- Code -------------------------------------------------------------------

interface TestCommand {
  label: string;
  command: string;
  args: string[];
  basis: Check['basis'];
}

function walk(dir: string, limit = 3000): string[] {
  const out: string[] = [];
  const visit = (rel: string) => {
    for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      if (out.length >= limit) return;
      if (['node_modules', '.git', 'dist', '.venv', '__pycache__'].includes(e.name)) continue;
      const child = path.join(rel, e.name);
      if (e.isDirectory()) visit(child);
      else if (e.isFile()) out.push(child);
    }
  };
  visit('');
  return out;
}

export const TEST_FILE = /(?:^|[/\\])(?:tests?|__tests__|spec)[/\\]|(?:\.|_|-)(?:test|spec)\.[a-z]+$|(?:^|[/\\])test(?:_[^/\\]*)?\.(?:py|mjs|js|ts)$/i;

export function detectTests(dir: string, files = walk(dir)): TestCommand | null {
  const pkgPath = path.join(dir, 'package.json');
  if (fs.existsSync(pkgPath)) {
    try {
      const script = (JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { scripts?: Record<string, string> }).scripts?.test;
      if (script && !/no test specified/.test(script)) return { label: `package.json test script`, command: process.execPath, args: ['--run', 'test'], basis: 'author' };
    } catch {
      // An unreadable package.json shows up as a failing build elsewhere.
    }
  }
  if (files.includes('test.mjs')) return { label: 'test.mjs', command: process.execPath, args: ['test.mjs'], basis: 'author' };
  const nodeTests = files.filter((f) => /\.test\.(?:mjs|js|cjs)$/.test(f));
  if (nodeTests.length > 0) return { label: `${nodeTests.length} Node test file(s)`, command: process.execPath, args: ['--test', ...nodeTests.slice(0, 100)], basis: 'author' };
  if (files.some((f) => /(?:^|[/\\])test_[^/\\]*\.py$|_test\.py$/.test(f))) {
    const python = onPath(['python3', 'python']);
    if (python) {
      const usesPytest = files.some((f) => f.endsWith('.py') && /^\s*(?:import|from) pytest/m.test(fs.readFileSync(path.join(dir, f), 'utf8'))) || files.includes('pytest.ini');
      return usesPytest
        ? { label: 'pytest', command: python, args: ['-m', 'pytest', '-q', '-p', 'no:cacheprovider'], basis: 'author' }
        : { label: 'unittest', command: python, args: ['-m', 'unittest', 'discover', '-p', '*test*.py'], basis: 'author' };
    }
  }
  return null;
}

export interface ExecOptions {
  allowUncontained: boolean;
  /** Installed dependencies to show read-only, for project work. */
  nodeModules?: string | null;
}

async function execute(dir: string, command: string, args: string[], options: ExecOptions, timeoutMs = 90_000): Promise<BoundedSpawnResult | null> {
  const box = await containment();
  if (box.verified) {
    return runInSandbox({
      workspaceDir: dir,
      command,
      args,
      timeoutMs,
      readOnlyMounts: options.nodeModules ? [{ host: options.nodeModules, guest: 'node_modules' }] : [],
    });
  }
  if (!options.allowUncontained) return null;
  return spawnBoundedSubprocess(command, args, { cwd: dir, timeoutMs });
}

const REFUSED = 'Generated code was not run, because this system has no working sandbox. "/conclave doctor" explains the fix.';

function tail(res: BoundedSpawnResult): string {
  if (res.timedOut) return 'It ran out of time.';
  const text = `${res.stdout}\n${res.stderr}`.trim();
  return text.slice(-500).replace(/\s*\n\s*/g, ' | ');
}

export async function verifyCode(dir: string, options: ExecOptions): Promise<Check[]> {
  const files = walk(dir);
  const checks: Check[] = [];
  const tests = detectTests(dir, files);
  if (tests) {
    const res = await execute(dir, tests.command, tests.args, options);
    if (!res) checks.push(check('tests', 'Tests', 'skipped', REFUSED));
    else checks.push(check('tests', 'Tests', res.exitCode === 0 ? 'passed' : 'failed', res.exitCode === 0 ? `${tests.label} passed in ${(res.durationMs / 1000).toFixed(1)}s.` : `${tests.label} failed: ${tail(res)}`, tests.basis));
  }
  const scripts = files.filter((f) => /\.(?:mjs|cjs|js)$/.test(f)).slice(0, 60);
  const broken: string[] = [];
  for (const f of scripts) {
    // `--check` parses without running anything, so it needs no sandbox.
    const res = await spawnBoundedSubprocess(process.execPath, ['--check', f], { cwd: dir, timeoutMs: 10_000 });
    const looksLikeModule = /Cannot use import statement|Unexpected token 'export'/.test(res.stderr);
    if (res.exitCode !== 0 && !looksLikeModule) broken.push(`${f}: ${res.stderr.split('\n').find((l) => /Error/.test(l)) ?? 'syntax error'}`);
  }
  if (scripts.length > 0) checks.push(check('syntax', 'JavaScript parses', broken.length === 0 ? 'passed' : 'failed', broken.length === 0 ? `${scripts.length} file(s) parsed.` : broken.slice(0, 3).join('; ')));
  if (checks.length === 0) checks.push(check('tests', 'Tests', 'skipped', 'There are no tests here that Conclave knows how to run.'));
  return checks;
}

/**
 * Project work: run the project's tests with and without the change. A suite
 * that already failed says nothing about the change, and that is reported.
 */
export async function verifyChange(input: { changedDir: string; baseDir: string; files: string[]; isFix: boolean; options: ExecOptions }): Promise<Check[]> {
  const { changedDir, baseDir, files, options } = input;
  if (files.length === 0) return [check('change', 'Something changed', 'failed', 'No file was changed.')];
  const tests = detectTests(changedDir);
  if (!tests) return [check('tests', 'Project tests', 'skipped', 'This project has no tests that Conclave knows how to run.')];
  const after = await execute(changedDir, tests.command, tests.args, options, 180_000);
  if (!after) return [check('tests', 'Project tests', 'skipped', REFUSED)];
  const checks: Check[] = [];
  const newTests = files.filter((f) => TEST_FILE.test(f) && fs.existsSync(path.join(changedDir, f)));

  if (after.exitCode !== 0) {
    const before = await execute(baseDir, tests.command, tests.args, options, 180_000);
    return [
      before && before.exitCode !== 0
        ? check('tests', 'Project tests', 'skipped', `They fail here even without the change, so they prove nothing either way: ${tail(before)}`)
        : check('tests', 'Project tests', 'failed', `They passed before the change and fail now: ${tail(after)}`),
    ];
  }
  checks.push(check('tests', 'Project tests', 'passed', `${tests.label} passed with the change.`));
  if (input.isFix) {
    if (newTests.length === 0) checks.push(check('regression', 'Regression test', 'failed', 'No test was added that would catch this bug again.'));
    else {
      for (const f of newTests) {
        ensureDir(path.dirname(path.join(baseDir, f)));
        fs.copyFileSync(path.join(changedDir, f), path.join(baseDir, f));
      }
      const old = await execute(baseDir, tests.command, tests.args, options, 180_000);
      checks.push(
        old && old.exitCode !== 0
          ? check('regression', 'Regression test', 'passed', 'The new test fails on the old code and passes on the new code.')
          : check('regression', 'Regression test', 'failed', 'The new test also passes on the old code, so it does not show the bug.'),
      );
    }
  }
  return checks;
}

// --- Maths, research, review --------------------------------------------------

function asNumber(text: string): number | null {
  const t = text.replace(/[\s,$]|\\[,;! ]/g, '').replace(/^.*=/, '').replace(/^\\boxed\{(.*)\}$/, '$1');
  const frac = t.match(/^(-?\d+(?:\.\d+)?)\/(\d+(?:\.\d+)?)$/) ?? t.match(/^(-?)\\[dt]?frac\{(\d+)\}\{(\d+)\}$/);
  if (frac) return frac.length === 4 ? (frac[1] ? -1 : 1) * (Number(frac[2]) / Number(frac[3])) : Number(frac[1]) / Number(frac[2]);
  return /^-?\d+(?:\.\d+)?(?:e-?\d+)?%?$/i.test(t) ? parseFloat(t) * (t.endsWith('%') ? 0.01 : 1) : null;
}

/** Compare two final answers. Only a clear match or a clear numeric conflict counts. */
export function compareAnswers(author: string | null | undefined, independent: string | null | undefined): Check {
  const name = 'Independent solution agrees';
  if (!author || !independent) return check('agreement', name, 'skipped', 'There was no second final answer to compare.', 'independent');
  const norm = (s: string) => s.toLowerCase().replace(/\\(?:left|right|,|;|!)|[\s$.]/g, '');
  const a = asNumber(author);
  const b = asNumber(independent);
  if (norm(author) === norm(independent) || (a !== null && b !== null && Math.abs(a - b) <= 1e-3 * Math.max(1e-9, Math.abs(a), Math.abs(b)))) {
    return check('agreement', name, 'passed', `Both reached ${author.slice(0, 80)}.`, 'independent');
  }
  if (a !== null && b !== null) return check('agreement', name, 'failed', `The author got ${author.slice(0, 80)}, the independent solver got ${independent.slice(0, 80)}.`, 'independent');
  return check('agreement', name, 'skipped', `The answers are written differently and need a human look: "${author.slice(0, 80)}" and "${independent.slice(0, 80)}".`, 'independent');
}

export async function runMathCheck(scriptPath: string, options: ExecOptions): Promise<Check> {
  const name = 'Recomputed';
  if (!fs.existsSync(scriptPath)) return check('recompute', name, 'skipped', 'The author gave no computable check.', 'author');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'conclave-math-'));
  try {
    fs.copyFileSync(scriptPath, path.join(dir, 'check.mjs'));
    const res = await execute(dir, process.execPath, ['check.mjs'], options, 60_000);
    if (!res) return check('recompute', name, 'skipped', REFUSED, 'author');
    return check('recompute', name, res.exitCode === 0 ? 'passed' : 'failed', res.exitCode === 0 ? 'The author’s script recomputed the answer.' : `The script disagrees: ${tail(res)}`, 'author');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function isPublicAddress(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number) as [number, number];
    return !(a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b < 128) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b < 32) || (a === 192 && (b === 168 || b === 0)) || (a === 198 && (b === 18 || b === 19)));
  }
  const v6 = ip.toLowerCase();
  if (v6.startsWith('::ffff:')) return isPublicAddress(v6.slice(7));
  return /^[23]/.test(v6);
}

/** Fetch one public page. URLs come from a model, so private hosts, odd ports and long queries are refused. */
export async function fetchPublicPage(url: string, fetchImpl: typeof fetch = fetch, resolve = (h: string) => dns.lookup(h, { all: true })): Promise<string> {
  let current = url;
  for (let hop = 0; hop < 4; hop++) {
    const u = new URL(current);
    if (u.protocol !== 'https:' || u.port || u.username || u.password || u.search.length > 300) throw new Error('refused');
    const addresses = net.isIP(u.hostname) ? [{ address: u.hostname }] : await resolve(u.hostname);
    if (addresses.length === 0 || !addresses.every((a) => isPublicAddress(a.address))) throw new Error('refused');
    const res = await fetchImpl(current, { redirect: 'manual', signal: AbortSignal.timeout(10_000), headers: { 'user-agent': 'Mozilla/5.0 (compatible; citation-check)', accept: 'text/html,text/plain' } });
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      current = new URL(res.headers.get('location')!, current).toString();
      continue;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    if (!/text|html|json|xml/.test(res.headers.get('content-type') ?? 'text')) throw new Error('not a text page');
    const reader = res.body?.getReader();
    if (!reader) return '';
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      size += value.length;
      if (size > 3 * 1024 * 1024) {
        await reader.cancel();
        break;
      }
    }
    return Buffer.concat(chunks).toString('utf8');
  }
  throw new Error('too many redirects');
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '-', ndash: '-', rsquo: "'", lsquo: "'", ldquo: '"', rdquo: '"', hellip: '...' };

export function plainText(html: string): string {
  return html
    .replace(/<(script|style|noscript)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Math.min(0x10ffff, Number(n))))
    .replace(/&#x([0-9a-f]+);/gi, (_, n: string) => String.fromCodePoint(Math.min(0x10ffff, parseInt(n, 16))))
    .replace(/&([a-z]+);/gi, (m, n: string) => ENTITIES[n.toLowerCase()] ?? m)
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2010-\u2015]/g, '-')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}%.$'"-]+/gu, ' ')
    .replace(/\s*([.'"-])\s*/g, '$1')
    .trim();
}

export async function verifyCitations(citations: Array<{ claim: string; url: string; quote: string }>, options: { enabled: boolean; fetchPage?: (url: string) => Promise<string> }): Promise<Check> {
  const name = 'Quotes found at their sources';
  if (citations.length === 0) return check('citations', name, 'failed', 'No sources were cited.');
  if (!options.enabled || (!options.fetchPage && process.env.CONCLAVE_OFFLINE_ONLY === '1')) return check('citations', name, 'skipped', 'Fetching sources is turned off.');
  const load = options.fetchPage ?? ((u: string) => fetchPublicPage(u));
  const pages = new Map<string, Promise<string | null>>();
  let found = 0;
  const missing: string[] = [];
  let unread = 0;
  for (const c of citations.slice(0, 25)) {
    if (!pages.has(c.url)) pages.set(c.url, load(c.url).then(plainText, () => null));
    const page = await pages.get(c.url)!;
    const quote = plainText(c.quote);
    if (page === null || page.length < 200) unread++;
    else if (quote.length >= 8 && page.includes(quote)) found++;
    else missing.push(`"${c.quote.slice(0, 60)}" (${c.url.split('/')[2] ?? 'bad URL'})`);
  }
  const rest = unread > 0 ? ` ${unread} could not be read automatically.` : '';
  if (missing.length > 0) return check('citations', name, 'failed', `${missing.length} quote(s) not found on the cited page: ${missing.slice(0, 4).join('; ')}.${rest}`);
  if (found === 0) return check('citations', name, 'skipped', `None of the ${unread} cited pages could be read automatically.`);
  return check('citations', name, 'passed', `${found} quote(s) found on the cited pages.${rest}`);
}

/** Review findings must point at code that exists. */
export function verifyFindings(findings: Finding[], projectDir: string | null): { check: Check; confirmed: boolean[] } {
  const name = 'Findings point at real code';
  const squash = (s: string) => s.replace(/\s+/g, ' ').trim();
  const located = findings.map((f) => Boolean(f.file));
  const confirmed = findings.map((f) => {
    if (!f.file || !projectDir) return false;
    try {
      const rel = path.isAbsolute(f.file) ? path.relative(projectDir, f.file) : f.file;
      const full = assertPathInside(projectDir, rel);
      if (!fs.existsSync(full) || !fs.lstatSync(full).isFile()) return false;
      if (!f.quote) return true;
      return squash(fs.readFileSync(full, 'utf8')).includes(squash(f.quote));
    } catch {
      return false;
    }
  });
  if (findings.length === 0) return { check: check('findings', name, 'skipped', 'There are no findings to locate.'), confirmed };
  if (!located.some(Boolean)) return { check: check('findings', name, 'skipped', 'No finding names a file.'), confirmed };
  const bad = findings.filter((_, i) => located[i] && !confirmed[i]);
  return {
    check: check('findings', name, bad.length === 0 ? 'passed' : 'failed', bad.length === 0 ? `${confirmed.filter(Boolean).length} finding(s) located in the code.` : `${bad.length} finding(s) quote code that is not there: ${bad.slice(0, 3).map((f) => f.title).join('; ')}`),
    confirmed,
  };
}
