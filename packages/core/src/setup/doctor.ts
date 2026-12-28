import { parse as parseToml } from 'smol-toml';
import fs from 'node:fs';
import path from 'node:path';
import { loadCatalog, loadPreferences } from '../council/prefs.js';
import { liveRadar } from '../council/live-radar.js';
import { readMeasuredUsage } from '../council/usage.js';
import { findBrowser } from '../council/verify.js';
import { containment } from '../sandbox.js';
import { readJsonIfExists } from '../storage.js';
import { VERSION } from '../version.js';
import { appPaths, MIN_NODE, nodeIsNewEnough, SERVER_NAME, type InstallManifest } from './install.js';
import { detectT3, mcpTargets, realEnv, skillTargets, type SetupEnv } from './t3.js';

export interface Finding {
  status: 'ok' | 'warn' | 'fail';
  name: string;
  detail: string;
  fix?: string;
}

/** Everything a setup problem can hide in. Changes no setting; it may refresh the benchmark data. */
export async function doctor(options: { home?: string; where?: SetupEnv } = {}): Promise<Finding[]> {
  const where = options.where ?? realEnv();
  const paths = appPaths(options.home);
  const out: Finding[] = [];
  const add = (status: Finding['status'], name: string, detail: string, fix?: string) => out.push({ status, name, detail, ...(fix ? { fix } : {}) });

  const [major, minor] = process.versions.node.split('.').map(Number) as [number, number];
  if (nodeIsNewEnough([major, minor])) add('ok', 'Node.js', process.versions.node);
  else add('fail', 'Node.js', `${process.versions.node} is too old.`, `Install Node.js ${MIN_NODE.join('.')} or newer.`);

  const t3 = await detectT3(where);
  if (!t3.found) add('fail', 'T3 Code', `Not found at ${t3.home}.`, 'Install and start T3 Code once. For another data folder, set T3CODE_HOME.');
  else if (t3.settingsError) add('fail', 'T3 Code settings', `${t3.settingsPath}: ${t3.settingsError}`, 'Fix the JSON. T3 ignores the whole file until then.');
  else add('ok', 'T3 Code', `${t3.version ?? 'Version unknown'}; agents found: ${t3.drivers.join(', ') || 'none'}`);

  const manifest = readJsonIfExists<InstallManifest>(paths.manifest);
  if (!manifest) add('fail', 'Install', 'Conclave is not installed for this user.', 'npx https://github.com/YaBoiPolygon/conclave/releases/latest/download/conclave-t3.tgz install');
  else {
    const again = `"${paths.bin}" install`;
    if (manifest.version !== VERSION) add('warn', 'Version', `Installed ${manifest.version}, this is ${VERSION}.`, again);
    if (!fs.existsSync(manifest.command)) add('fail', 'Node.js path', `${manifest.command} no longer exists.`, 'Run the install command again.');
    for (const target of mcpTargets(t3, where)) {
      let has = false;
      try {
        const text = fs.readFileSync(target.path, 'utf8');
        has = target.format === 'toml' ? Boolean((parseToml(text.replace(/^\uFEFF/, '')) as { mcp_servers?: Record<string, unknown> }).mcp_servers?.[SERVER_NAME]) : Boolean((JSON.parse(text.replace(/^\uFEFF/, '')) as { mcpServers?: Record<string, unknown> }).mcpServers?.[SERVER_NAME]);
      } catch {
        has = false;
      }
      if (has) add('ok', `Registered with ${target.agent}`, target.path);
      else add('fail', `Registered with ${target.agent}`, `Missing in ${target.path}.`, again);
    }
    const text = fs.existsSync(path.join(paths.app, 'skill', 'SKILL.md')) ? fs.readFileSync(path.join(paths.app, 'skill', 'SKILL.md'), 'utf8') : null;
    for (const { agent, dir } of skillTargets(t3, where)) {
      const file = path.join(dir, 'SKILL.md');
      if (!fs.existsSync(file)) add('fail', `Skill for ${agent}`, `Missing at ${file}.`, again);
      else if (text && fs.readFileSync(file, 'utf8') !== text) add('warn', `Skill for ${agent}`, 'Out of date.', again);
      else add('ok', `Skill for ${agent}`, file);
    }
  }

  const catalog = loadCatalog(options.home);
  if (!catalog) add('warn', 'Accounts', 'Not read yet. The first /conclave run does this.');
  else {
    const usable = catalog.accounts.filter((a) => a.usable);
    const off = catalog.accounts.filter((a) => !a.usable);
    add(usable.length > 0 ? 'ok' : 'fail', 'Accounts', `${usable.length} can run child tasks${off.length > 0 ? `; not usable: ${off.map((a) => `${a.nickname} (${a.unusableReason})`).join(', ')}` : ''}. Read ${catalog.syncedAt.slice(0, 16).replace('T', ' ')} UTC.`, usable.length > 0 ? undefined : 'Sign in to a provider in T3 Settings.');
    if (catalog.runtimeMode && catalog.runtimeMode !== 'full-access') add('warn', 'Permissions', `The last chat ran in "${catalog.runtimeMode}". Child tasks may stop to ask for approval, because their files live in ${paths.home}.`, 'Use Full access for council chats, or approve the prompts.');
  }

  const box = await containment();
  if (box.verified) add('ok', 'Sandbox', `${box.kind}: no network, home folder hidden, writes limited to the workspace.`);
  else {
    const fix =
      process.platform === 'linux'
        ? 'Install bubblewrap (for example: sudo apt install bubblewrap). On Ubuntu 24.04 and newer, also allow it to use user namespaces; see docs/security.md.'
        : process.platform === 'win32'
          ? 'Run T3 Code in WSL2 for a sandbox.'
          : undefined;
    add('warn', 'Sandbox', `Not working (${box.checks.find((c) => !c.passed)?.detail ?? 'unknown'}). Generated code is not executed${loadPreferences(options.home).settings.allowUncontained ? ', except that you allowed it without a sandbox' : ''}.`, fix);
  }

  const browser = await findBrowser();
  if (browser) add('ok', 'Browser', `${browser.path} (${browser.from})`);
  else add('warn', 'Browser', 'No Chromium or Chrome found, so web pages are not checked.', `"${paths.bin}" browser install   (about 150 MB), or set CHROMIUM_PATH`);

  const radar = await liveRadar(options.home, 20_000);
  if (radar) add('ok', 'Benchmark data', `${radar.sources.filter((s) => s.status === 'ok' || s.status === 'not_modified').length} sources, updated ${radar.createdAt.slice(0, 10)}`);
  else add('warn', 'Benchmark data', 'None yet. Models would be chosen by availability alone.', `"${paths.bin}" radar refresh`);

  const usage = await readMeasuredUsage(catalog?.accounts ?? []);
  add(usage.available ? 'ok' : 'warn', 'Usage numbers', usage.available ? usage.reason : `Estimated. ${usage.reason}`);
  return out;
}

export function doctorText(findings: Finding[]): string {
  const mark = { ok: 'ok  ', warn: 'warn', fail: 'FAIL' };
  const bad = findings.filter((f) => f.status === 'fail').length;
  const warn = findings.filter((f) => f.status === 'warn').length;
  return [...findings.map((f) => `${mark[f.status]}  ${f.name}: ${f.detail}${f.fix ? `\n      Fix: ${f.fix}` : ''}`), '', bad > 0 ? `${bad} problem(s) to fix.` : warn > 0 ? `Ready, with ${warn} note(s).` : 'Ready.'].join('\n');
}
