import dns from 'node:dns/promises';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { Readable } from 'node:stream';
import { containment, runInSandbox, sanitizeDiagnostics, spawnBoundedSubprocess, type BoundedSpawnResult } from '../sandbox.js';
import { assertPathInside, ensureDir, readInside, writeInside } from '../storage.js';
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
  /** Set when the critic wrote this test. */
  by?: 'critic';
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
  by?: 'critic';
}

export async function verifyWebApp(dir: string, shotsDir: string, acceptance: AcceptanceSet[], options: Pick<ExecOptions, 'allowUncontained'> = { allowUncontained: false }): Promise<Check[]> {
  const checks = await browserChecks(dir, shotsDir, acceptance, options, null);
  // One more try with the longest patience. A page that hangs by itself fails to load again, which is then its fault.
  return checks.some((c) => c.id === 'web-runner' && /timeout/i.test(c.summary)) ? browserChecks(dir, shotsDir, acceptance, options, 8) : checks;
}

async function browserChecks(dir: string, shotsDir: string, acceptance: AcceptanceSet[], options: Pick<ExecOptions, 'allowUncontained'>, fixedPace: number | null): Promise<Check[]> {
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
    const args = [
      '--disable-gpu',
      '--disable-dev-shm-usage',
      // Request interception does not see WebSockets or WebRTC, so everything but our own server goes to a dead proxy.
      '--proxy-server=http://127.0.0.1:9',
      `--proxy-bypass-list=<-loopback>;${new URL(origin).host}`,
      '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
    ];
    let note = '';
    let browser;
    try {
      browser = await chromium.launch({ executablePath: browserInfo.path, headless: true, chromiumSandbox: true, args, env });
    } catch (err) {
      // Some containers and kernels cannot nest the browser's own sandbox. The page is generated code, so that needs the user's consent.
      if (!options.allowUncontained) {
        return [check('web-browser', 'Browser checks', 'skipped', `The page was not opened, because the browser could not start with its sandbox. "/conclave doctor" explains the fix. ${err instanceof Error ? err.message.split('\n')[0] : ''}`)];
      }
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
        const flowName = set.basis === 'independent' ? 'Main task works (independent test)' : 'Main task works (author’s test)';
        if (!set.steps.some((x) => x.do === 'expect-text')) {
          checks.push(check(`web-flow-${i + 1}`, flowName, 'skipped', 'This test never says what should appear, so passing it would prove nothing.', set.basis));
          continue;
        }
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
        checks.push({
          ...check(
            `web-flow-${i + 1}`,
            flowName,
            !failure ? 'passed' : set.basis === 'independent' && !set.strict && failure.startsWith('could not') ? 'skipped' : 'failed',
            failure ? `Step ${done + 1} of ${set.steps.length}: ${failure}.` : `All ${set.steps.length} steps passed.`,
            set.basis,
            fs.existsSync(shot) ? [shot] : [],
          ),
          ...(set.by ? { by: set.by } : {}),
        });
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
  if (nodeTests.length > 0) return { label: `${nodeTests.length} Node test file(s)`, command: process.execPath, args: ['--test', ...nodeTests.slice(0, 100).map((f) => `./${f}`)], basis: 'author' };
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
    // `--check` parses without running anything, so it needs no sandbox. The absolute path matters:
    // a generated file may be called "--import=…", and Node would obey that.
    const res = await spawnBoundedSubprocess(process.execPath, ['--check', path.resolve(dir, f)], { cwd: dir, timeoutMs: 10_000 });
    const looksLikeModule = /Cannot use import statement|Unexpected token 'export'/.test(res.stderr);
    if (res.exitCode !== 0 && !looksLikeModule) broken.push(`${f}: ${res.stderr.split('\n').find((l) => /Error/.test(l)) ?? 'syntax error'}`);
  }
  if (scripts.length > 0) checks.push(check('syntax', 'JavaScript parses', broken.length === 0 ? 'passed' : 'failed', broken.length === 0 ? `${scripts.length} file(s) parsed.` : broken.slice(0, 3).join('; ')));
  if (checks.length === 0) checks.push(check('tests', 'Tests', 'skipped', 'There are no tests here that Conclave knows how to run.'));
  return checks;
}

/** Files that decide what a test run means. Whoever edits them decides the result. */
const TEST_CONFIG = /(?:^|[/\\])(?:conftest\.py|pytest\.ini|tox\.ini|setup\.cfg|\.mocharc[^/\\]*|(?:vitest|jest|playwright|ava|karma)\.config\.[a-z]+)$/i;
const COULD_NOT_RUN = /ERR_MODULE_NOT_FOUND|Cannot find module|does not provide an export|SyntaxError|ModuleNotFoundError|ImportError|Missing script|not found|No such file/i;

function testScript(dir: string): string | null {
  try {
    return JSON.stringify((JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')) as { scripts?: Record<string, string> }).scripts ?? {});
  } catch {
    return null;
  }
}

/**
 * Project work: run the project's tests with and without the change. A suite
 * that already failed says nothing about the change, and that is reported. The
 * suite only counts as independent if the author left it alone.
 */
export async function verifyChange(input: { changedDir: string; baseDir: string; files: string[]; isFix: boolean; options: ExecOptions }): Promise<Check[]> {
  const { changedDir, baseDir, files, options } = input;
  if (files.length === 0) return [check('change', 'Something changed', 'failed', 'No file was changed.')];
  const tests = detectTests(changedDir);
  if (!tests) return [check('tests', 'Project tests', 'skipped', 'This project has no tests that Conclave knows how to run.')];

  // Everything about the tests is decided and read before any generated code runs.
  const baseFiles = new Set(walk(baseDir).map((f) => f.split(path.sep).join('/')));
  const hadSuite = detectTests(baseDir) !== null && [...baseFiles].some((f) => TEST_FILE.test(f));
  const suiteEdited = files.some((f) => baseFiles.has(f) && TEST_FILE.test(f)) || files.some((f) => TEST_CONFIG.test(f)) || testScript(changedDir) !== testScript(baseDir);
  const basis: Check['basis'] = hadSuite && !suiteEdited ? 'tool' : 'author';
  const newTests = files.flatMap((f) => {
    const data = TEST_FILE.test(f) ? readInside(changedDir, f) : null;
    return data ? [{ file: f, data }] : [];
  });

  const after = await execute(changedDir, tests.command, tests.args, options, 180_000);
  if (!after) return [check('tests', 'Project tests', 'skipped', REFUSED)];
  if (after.exitCode !== 0) {
    const before = hadSuite ? await execute(baseDir, tests.command, tests.args, options, 180_000) : null;
    return [
      before && before.exitCode !== 0
        ? check('tests', 'Project tests', 'skipped', `They fail here even without the change, so they prove nothing either way: ${tail(before)}`)
        : check('tests', 'Project tests', 'failed', `${before ? 'They passed before the change and fail now' : 'They fail'}: ${tail(after)}`, basis),
    ];
  }
  const checks = [check('tests', 'Project tests', 'passed', `${tests.label} passed with the change.${hadSuite && suiteEdited ? ' The change also edits the existing tests or their setup.' : ''}`, basis)];
  if (input.isFix) checks.push(await regressionCheck(baseDir, newTests, hadSuite, options));
  return checks;
}

/** The new test has to fail on the old code because of the bug, not because it cannot run there. */
async function regressionCheck(baseDir: string, newTests: Array<{ file: string; data: Buffer }>, hadSuite: boolean, options: ExecOptions): Promise<Check> {
  const say = (status: Check['status'], text: string) => check('regression', 'Regression test', status, text, 'author');
  if (newTests.length === 0) return say('failed', 'No test was added that would catch this bug again.');
  if (hadSuite) {
    const own = detectTests(baseDir)!;
    const clean = await execute(baseDir, own.command, own.args, options, 180_000);
    if (!clean || clean.exitCode !== 0) return say('skipped', 'The project’s tests already failed before the fix, so the new test could not be compared.');
  }
  for (const t of newTests) writeInside(baseDir, t.file, t.data);
  const withNew = detectTests(baseDir);
  if (!withNew) return say('skipped', 'The old version has no way to run the new test.');
  const old = await execute(baseDir, withNew.command, withNew.args, options, 180_000);
  if (!old) return say('skipped', REFUSED);
  if (old.exitCode === 0) return say('failed', 'The new test also passes on the old code, so it does not show the bug.');
  if (old.timedOut || COULD_NOT_RUN.test(`${old.stdout}\n${old.stderr}`)) return say('skipped', 'The new test could not run on the old code, so it does not prove that the bug was there.');
  return say('passed', 'The new test fails on the old code and passes on the new code.');
}

// --- Maths, research, review --------------------------------------------------

/** A whole answer that is one number, with how many decimals it was given to (null: exact, like a fraction). */
function asNumber(text: string): { value: number; decimals: number | null } | null {
  let t = text.replace(/\\[,;! ]|[\s$]/g, '').replace(/^\\boxed\{(.*)\}$/, '$1').replace(/^[a-z](?:_\w+)?=/i, '').replace(/\.$/, '');
  if (/^-?\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(t)) t = t.replaceAll(',', '');
  const frac = t.match(/^(-?)(\d+)\/(\d+)$/) ?? t.match(/^(-?)\\[dt]?frac\{(\d+)\}\{(\d+)\}$/);
  if (frac) return Number(frac[3]) === 0 ? null : { value: ((frac[1] ? -1 : 1) * Number(frac[2])) / Number(frac[3]), decimals: null };
  const m = t.match(/^-?\d+(?:\.(\d+))?(e-?\d+)?(%)?$/i);
  if (!m) return null;
  return m[3] ? { value: parseFloat(t) / 100, decimals: (m[1]?.length ?? 0) + 2 } : { value: parseFloat(t), decimals: m[2] ? 0 : (m[1]?.length ?? 0) };
}

/** Equal, or one is the other rounded to at least two decimals. */
function sameNumber(a: { value: number; decimals: number | null }, b: { value: number; decimals: number | null }): boolean {
  const gap = Math.abs(a.value - b.value);
  if (gap <= 1e-12 * Math.max(1, Math.abs(a.value))) return true;
  const decimals = Math.min(a.decimals ?? Infinity, b.decimals ?? Infinity);
  return Number.isFinite(decimals) && decimals >= 2 && gap <= 0.500001 * 10 ** -decimals;
}

/** Compare two final answers. Only a clear match or a clear numeric conflict counts. */
export function compareAnswers(author: string | null | undefined, independent: string | null | undefined): Check {
  const name = 'Second solver agrees';
  if (!author || !independent) return check('agreement', name, 'skipped', 'There was no second final answer to compare.', 'independent');
  const norm = (s: string) => s.toLowerCase().replace(/\\(?:left|right|,|;|!)|[\s$]/g, '').replace(/\.$/, '');
  const a = asNumber(author);
  const b = asNumber(independent);
  if (a && b ? sameNumber(a, b) : norm(author) === norm(independent)) return check('agreement', name, 'passed', `Both reached ${author.slice(0, 80)}.`, 'independent');
  if (a && b) return check('agreement', name, 'failed', `The author got ${author.slice(0, 80)}, the second solver got ${independent.slice(0, 80)}.`, 'independent');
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

/** Connect to the address that was checked, so a second DNS answer cannot point somewhere else. */
function pinnedGet(url: string, address: string): Promise<Response> {
  return new Promise((resolve, reject) => {
    const family = net.isIPv6(address) ? 6 : 4;
    const lookup = ((_host: string, o: { all?: boolean }, cb: (...a: unknown[]) => void) => (o.all ? cb(null, [{ address, family }]) : cb(null, address, family))) as unknown as net.LookupFunction;
    const req = https.get(url, { lookup, agent: false, timeout: 10_000, headers: { 'user-agent': 'Mozilla/5.0 (compatible; citation-check)', accept: 'text/html,text/plain', 'accept-encoding': 'identity' } }, (res) => {
      const status = res.statusCode ?? 500;
      const headers = new Headers(Object.entries(res.headers).filter((h): h is [string, string] => typeof h[1] === 'string'));
      const empty = status === 204 || status === 205 || status === 304;
      if (empty) res.resume();
      resolve(new Response(empty ? null : (Readable.toWeb(res) as never), { status, headers }));
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    AbortSignal.timeout(20_000).addEventListener('abort', () => req.destroy(new Error('timeout')));
  });
}

/** Fetch one public page. URLs come from a model, so private hosts, odd ports and long queries are refused. */
export async function fetchPublicPage(url: string, fetchImpl: (url: string, address: string) => Promise<Response> = pinnedGet, resolve = (h: string) => dns.lookup(h, { all: true })): Promise<string> {
  let current = url;
  for (let hop = 0; hop < 4; hop++) {
    const u = new URL(current);
    if (u.protocol !== 'https:' || u.port || u.username || u.password || u.search.length > 300) throw new Error('refused');
    const addresses = net.isIP(u.hostname) ? [{ address: u.hostname }] : await resolve(u.hostname);
    if (addresses.length === 0 || !addresses.every((a) => isPublicAddress(a.address))) throw new Error('refused');
    const res = await fetchImpl(current, addresses[0]!.address);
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
  const urls = [...new Set(citations.map((c) => c.url))];
  const next = async (): Promise<void> => {
    for (let u = urls.shift(); u !== undefined; u = urls.shift()) {
      const page = load(u).then(plainText, () => null);
      pages.set(u, page);
      await page;
    }
  };
  await Promise.all(Array.from({ length: 6 }, next));
  for (const c of citations) {
    const page = await pages.get(c.url)!;
    const quote = plainText(c.quote);
    if (page === null || page.length < 200) unread++;
    else if (quote.length >= 8 && page.includes(quote)) found++;
    else missing.push(`"${c.quote.slice(0, 60)}" (${c.url.split('/')[2] ?? 'bad URL'})`);
  }
  const rest = unread > 0 ? ` ${unread} could not be read automatically.` : '';
  if (missing.length > 0) return check('citations', name, 'failed', `${missing.length} quote(s) not found on the cited page: ${missing.slice(0, 4).join('; ')}.${rest}`);
  if (found === 0) return check('citations', name, 'skipped', `None of the ${unread} cited pages could be read automatically.`);
  // An unread page is an unchecked claim, so the whole answer is not checked.
  return check('citations', name, unread > 0 ? 'skipped' : 'passed', `${found} quote(s) found on the cited pages.${rest}`);
}

/** Review findings must point at code that exists. */
export function verifyFindings(findings: Finding[], projectDir: string | null): { check: Check; confirmed: boolean[] } {
  const name = 'Findings point at real code';
  const squash = (s: string) => s.replace(/\s+/g, ' ').trim();
  const confirmed = findings.map((f) => {
    if (!f.file || !projectDir || !f.quote || squash(f.quote).length < 4) return false;
    const rel = path.isAbsolute(f.file) ? path.relative(projectDir, f.file) : f.file;
    const text = readInside(projectDir, rel)?.toString('utf8');
    return text !== undefined && squash(text).includes(squash(f.quote));
  });
  if (findings.length === 0) return { check: check('findings', name, 'skipped', 'There are no findings to locate.'), confirmed };
  const wrong = findings.filter((f, i) => f.file && f.quote && !confirmed[i]);
  const loose = findings.filter((f, i) => !confirmed[i]).length - wrong.length;
  const found = `${confirmed.filter(Boolean).length} finding(s) located in the code.`;
  if (wrong.length > 0) return { check: check('findings', name, 'failed', `${wrong.length} finding(s) quote code that is not there: ${wrong.slice(0, 3).map((f) => f.title).join('; ')}`), confirmed };
  return { check: check('findings', name, loose > 0 ? 'skipped' : 'passed', loose > 0 ? `${found} ${loose} give no file and quote to look for.` : found), confirmed };
}
