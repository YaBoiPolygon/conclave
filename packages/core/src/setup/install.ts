import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { migrateDataDir } from '../council/prefs.js';
import { ensureDir, readJsonIfExists, resolveConclaveHome, writeJsonAtomic } from '../storage.js';
import { VERSION } from '../version.js';
import { detectT3, mcpTargets, realEnv, skillTargets, type ConfigTarget, type SetupEnv, type T3Setup } from './t3.js';

export const SERVER_NAME = 'conclave';
const BEGIN = '# >>> conclave (managed by "conclave install") >>>';
const END = '# <<< conclave <<<';
export const MIN_NODE = [22, 12] as const;

export interface InstallManifest {
  schemaVersion: 1;
  version: string;
  installedAt: string;
  command: string;
  args: string[];
  configs: ConfigTarget[];
  skills: string[];
  link: string | null;
}

export interface Step {
  what: string;
  path: string;
  status: 'added' | 'updated' | 'unchanged' | 'removed' | 'failed';
  detail?: string;
}

export interface InstallOptions {
  where?: SetupEnv;
  conclaveHome?: string;
  /** The built package to install from. */
  sourceDir: string;
  /** Resolves a runtime dependency to its folder. */
  resolveDependency: (name: string) => string;
  nodePath?: string;
}

export const RUNTIME_DEPENDENCIES = ['playwright-core', 'axe-core'];

export function appPaths(conclaveHome?: string) {
  const home = resolveConclaveHome(conclaveHome);
  return { home, app: path.join(home, 'app'), entry: path.join(home, 'app', 'conclave.mjs'), bin: path.join(home, 'bin', process.platform === 'win32' ? 'conclave.cmd' : 'conclave'), manifest: path.join(home, 'install.json'), backups: path.join(home, 'backups') };
}

/** Folders that vanish on their own: version-manager shims for one shell, and garbage-collected stores. */
const FLEETING = /^\/nix\/store\/|fnm_multishells|[/\\]_npx[/\\]|^\/tmp\/|^\/private\/var\/folders\//;

function versionOf(node: string): [number, number] | null {
  try {
    const m = execFileSync(node, ['--version'], { encoding: 'utf8', timeout: 5000 }).match(/v(\d+)\.(\d+)/);
    return m ? [Number(m[1]), Number(m[2])] : null;
  } catch {
    return null;
  }
}
export const nodeIsNewEnough = (v: readonly [number, number]) => v[0] > MIN_NODE[0] || (v[0] === MIN_NODE[0] && v[1] >= MIN_NODE[1]);

/** An absolute Node path that still works after an update or in a desktop app without a shell PATH. */
export function stableNode(env: NodeJS.ProcessEnv = process.env): { path: string; stable: boolean } {
  const name = process.platform === 'win32' ? 'node.exe' : 'node';
  for (const dir of (env.PATH ?? '').split(path.delimiter)) {
    const candidate = path.join(dir, name);
    if (!dir || !path.isAbsolute(dir) || FLEETING.test(candidate) || !fs.existsSync(candidate)) continue;
    const v = versionOf(candidate);
    if (v && nodeIsNewEnough(v)) return { path: candidate, stable: true };
  }
  return { path: process.execPath, stable: !FLEETING.test(process.execPath) };
}

function backup(file: string, dir: string): void {
  if (!fs.existsSync(file)) return;
  ensureDir(dir);
  const name = file.replace(/[^A-Za-z0-9.-]+/g, '_').replace(/^_/, '');
  const target = path.join(dir, name);
  if (!fs.existsSync(target)) {
    fs.copyFileSync(file, target);
    fs.chmodSync(target, 0o600);
  }
}

/** Replace a file in one step, through symlinks (dotfile managers use them), keeping its permissions. */
function replaceFile(file: string, content: string): void {
  const target = fs.existsSync(file) ? fs.realpathSync(file) : file;
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const mode = fs.existsSync(target) ? fs.statSync(target).mode & 0o777 : 0o600;
  const tmp = `${target}.conclave-${process.pid}`;
  fs.writeFileSync(tmp, content, { mode });
  fs.chmodSync(tmp, mode);
  fs.renameSync(tmp, target);
}

function readJsonConfig(file: string): { data: Record<string, unknown>; indent: string | number; newline: string } {
  if (!fs.existsSync(file) || fs.statSync(file).size === 0) return { data: {}, indent: 2, newline: '\n' };
  const text = fs.readFileSync(file, 'utf8');
  const data = JSON.parse(text.replace(/^\uFEFF/, '')) as unknown;
  if (typeof data !== 'object' || data === null || Array.isArray(data)) throw new Error('It is not a JSON object.');
  return { data: data as Record<string, unknown>, indent: text.match(/^([ \t]+)"/m)?.[1] ?? (text.includes('\n') ? 2 : 0), newline: text.endsWith('\n') ? '\n' : '' };
}

type Entry = { command: string; args: string[] };
const isOurs = (e: unknown): boolean => {
  const args = typeof e === 'object' && e !== null ? (e as { args?: unknown }).args : null;
  return Array.isArray(args) && args.some((a) => typeof a === 'string' && /conclave\.mjs$/.test(a));
};

/** Add, refresh or remove one entry. Everything else in the file stays byte for byte where the format allows. */
export function editConfig(target: ConfigTarget, entry: Entry | null, backups: string): Step {
  const what = `MCP server for ${target.agent}`;
  try {
    if (target.format === 'toml') {
      const old = fs.existsSync(target.path) ? fs.readFileSync(target.path, 'utf8') : '';
      const start = old.indexOf(BEGIN);
      const stop = old.indexOf(END);
      const rest = start >= 0 && stop > start ? old.slice(0, start).replace(/\n+$/, '\n') + old.slice(stop + END.length).replace(/^\n/, '') : old;
      if (new RegExp(`^\\s*\\[mcp_servers\\.(?:"${SERVER_NAME}"|${SERVER_NAME})\\]`, 'm').test(rest)) {
        return { what, path: target.path, status: 'failed', detail: `It already has its own [mcp_servers.${SERVER_NAME}]. Remove that section and run install again.` };
      }
      const block = entry ? `${rest && !rest.endsWith('\n') ? '\n' : ''}${rest ? '\n' : ''}${BEGIN}\n[mcp_servers.${SERVER_NAME}]\ncommand = ${JSON.stringify(entry.command)}\nargs = [${entry.args.map((a) => JSON.stringify(a)).join(', ')}]\ntool_timeout_sec = 120\n${END}\n` : '';
      const next = rest + block;
      if (next === old) return { what, path: target.path, status: 'unchanged' };
      backup(target.path, backups);
      replaceFile(target.path, next);
      return { what, path: target.path, status: entry ? (start >= 0 ? 'updated' : 'added') : 'removed' };
    }
    if (!entry && !fs.existsSync(target.path)) return { what, path: target.path, status: 'unchanged' };
    const { data, indent, newline } = readJsonConfig(target.path);
    const servers = (data.mcpServers ?? {}) as Record<string, unknown>;
    if (typeof servers !== 'object' || Array.isArray(servers)) throw new Error('"mcpServers" is not an object.');
    const old = servers[SERVER_NAME];
    if (entry && old && !isOurs(old)) return { what, path: target.path, status: 'failed', detail: `It already has another server named "${SERVER_NAME}". Rename or remove it and run install again.` };
    if (!entry && (!old || !isOurs(old))) return { what, path: target.path, status: 'unchanged' };
    // Keep fields the user or T3 added, such as "enabled": false.
    const next = entry ? { ...(old as object | undefined), ...entry, ...(target.agent === 'Claude' ? { type: 'stdio' } : {}) } : undefined;
    if (next && JSON.stringify(next) === JSON.stringify(old)) return { what, path: target.path, status: 'unchanged' };
    if (next) servers[SERVER_NAME] = next;
    else delete servers[SERVER_NAME];
    if (Object.keys(servers).length > 0 || data.mcpServers === undefined) data.mcpServers = servers;
    if (!entry && Object.keys(servers).length === 0) delete data.mcpServers;
    backup(target.path, backups);
    replaceFile(target.path, JSON.stringify(data, null, indent) + newline);
    return { what, path: target.path, status: entry ? (old ? 'updated' : 'added') : 'removed' };
  } catch (err) {
    return { what, path: target.path, status: 'failed', detail: `${err instanceof Error ? err.message : err} The file was left alone.` };
  }
}

function copyFolder(from: string, to: string): void {
  // Skip Playwright's trace viewer and recorder: large, and only its own tools use them.
  fs.cpSync(from, to, { recursive: true, dereference: true, filter: (src) => !/[/\\]lib[/\\]vite(?:[/\\]|$)/.test(src) });
}

export interface InstallReport {
  t3: T3Setup;
  steps: Step[];
  warnings: string[];
  ok: boolean;
}

export async function install(options: InstallOptions): Promise<InstallReport> {
  const where = options.where ?? realEnv();
  const paths = appPaths(options.conclaveHome);
  const t3 = await detectT3(where);
  const steps: Step[] = [];
  const warnings: string[] = [];
  const moved = migrateDataDir(paths.home).note;
  if (moved) warnings.push(moved);
  const old = readJsonIfExists<InstallManifest>(paths.manifest);

  // The app. Built next to the old one and swapped in, so an interrupted update leaves a working copy.
  const staging = `${paths.app}.new`;
  const same = path.resolve(options.sourceDir) === path.resolve(paths.app);
  if (!same) {
    fs.rmSync(staging, { recursive: true, force: true });
    ensureDir(staging);
    fs.copyFileSync(path.join(options.sourceDir, 'conclave.mjs'), path.join(staging, 'conclave.mjs'));
    copyFolder(path.join(options.sourceDir, 'skill'), path.join(staging, 'skill'));
    for (const name of RUNTIME_DEPENDENCIES) copyFolder(options.resolveDependency(name), path.join(staging, 'node_modules', name));
    writeJsonAtomic(path.join(staging, 'package.json'), { name: 'conclave-t3', version: VERSION, private: true, type: 'module' });
    const previous = `${paths.app}.old`;
    fs.rmSync(previous, { recursive: true, force: true });
    if (fs.existsSync(paths.app)) fs.renameSync(paths.app, previous);
    fs.renameSync(staging, paths.app);
    fs.rmSync(previous, { recursive: true, force: true });
    steps.push({ what: `Conclave ${VERSION}`, path: paths.app, status: old ? 'updated' : 'added' });
  }

  const node = options.nodePath ? { path: options.nodePath, stable: true } : stableNode(where.env);
  if (!node.stable) warnings.push(`Node.js was only found at ${node.path}, which may disappear after an update. Run install again if Conclave stops starting.`);
  const entry: Entry = { command: node.path, args: [paths.entry, 'mcp'] };
  ensureDir(path.dirname(paths.bin));
  fs.writeFileSync(paths.bin, process.platform === 'win32' ? `@"${node.path}" "${paths.entry}" %*\r\n` : `#!/bin/sh\nexec "${node.path}" "${paths.entry}" "$@"\n`, { mode: 0o755 });

  // A convenience only, and never over something that is already there.
  let link: string | null = null;
  const localBin = path.join(where.userHome, '.local', 'bin');
  if (process.platform !== 'win32' && (where.env.PATH ?? '').split(path.delimiter).includes(localBin) && fs.existsSync(localBin)) {
    const file = path.join(localBin, 'conclave');
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (stat?.isSymbolicLink() && fs.readlinkSync(file) === paths.bin) link = file;
    else if (!stat) {
      fs.symlinkSync(paths.bin, file);
      link = file;
      steps.push({ what: 'Terminal command', path: file, status: 'added' });
    }
  }

  const backups = path.join(paths.backups, new Date().toISOString().replace(/[:.]/g, '-'));
  if (!t3.found) warnings.push(`T3 Code was not found at ${t3.home}. Start it once, then run install again.`);
  if (t3.settingsError && t3.sharesMcpServers) warnings.push(`${t3.settingsPath} cannot be read: ${t3.settingsError}`);
  const configs = mcpTargets(t3, where);
  // After a T3 update the server moves from each agent's file to T3's own. Do not leave it in both.
  for (const stale of old?.configs ?? []) if (!configs.some((c) => c.path === stale.path)) steps.push(editConfig(stale, null, backups));
  for (const target of configs) steps.push(editConfig(target, entry, backups));

  const skills = skillTargets(t3, where);
  const text = fs.readFileSync(path.join(paths.app, 'skill', 'SKILL.md'), 'utf8');
  for (const { agent, dir } of skills) {
    const file = path.join(dir, 'SKILL.md');
    const before = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
    if (before !== null && !/^name: conclave$/m.test(before)) {
      steps.push({ what: `Skill for ${agent}`, path: file, status: 'failed', detail: 'Another skill is already there.' });
      continue;
    }
    if (before !== text) {
      try {
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(file, text);
      } catch (err) {
        steps.push({ what: `Skill for ${agent}`, path: file, status: 'failed', detail: err instanceof Error ? err.message : String(err) });
        continue;
      }
    }
    steps.push({ what: `Skill for ${agent}`, path: file, status: before === null ? 'added' : before === text ? 'unchanged' : 'updated' });
  }
  if (configs.length === 0) warnings.push('No agent that T3 Code runs was found. Add a provider in T3 Settings, then run install again.');

  writeJsonAtomic(paths.manifest, { schemaVersion: 1, version: VERSION, installedAt: new Date().toISOString(), command: entry.command, args: entry.args, configs, skills: skills.map((s) => s.dir), link } satisfies InstallManifest);
  return { t3, steps, warnings, ok: steps.every((s) => s.status !== 'failed') && configs.length > 0 };
}

export function uninstall(options: { conclaveHome?: string; purge?: boolean }): { steps: Step[]; kept: string | null } {
  const paths = appPaths(options.conclaveHome);
  const manifest = readJsonIfExists<InstallManifest>(paths.manifest);
  const steps: Step[] = [];
  const backups = path.join(paths.backups, new Date().toISOString().replace(/[:.]/g, '-'));
  for (const target of manifest?.configs ?? []) steps.push(editConfig(target, null, backups));
  for (const dir of manifest?.skills ?? []) {
    const file = path.join(dir, 'SKILL.md');
    if (!fs.existsSync(file) || !/^name: conclave$/m.test(fs.readFileSync(file, 'utf8'))) continue;
    fs.rmSync(file);
    if (fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
    steps.push({ what: 'Skill', path: dir, status: 'removed' });
  }
  if (manifest?.link && fs.lstatSync(manifest.link, { throwIfNoEntry: false })?.isSymbolicLink() && fs.readlinkSync(manifest.link) === paths.bin) {
    fs.rmSync(manifest.link);
    steps.push({ what: 'Terminal command', path: manifest.link, status: 'removed' });
  }
  for (const p of [paths.app, path.dirname(paths.bin), paths.manifest]) {
    if (!fs.existsSync(p)) continue;
    fs.rmSync(p, { recursive: true, force: true });
    steps.push({ what: 'App files', path: p, status: 'removed' });
  }
  if (options.purge) {
    fs.rmSync(paths.home, { recursive: true, force: true });
    steps.push({ what: 'Runs, preferences and backups', path: paths.home, status: 'removed' });
    return { steps, kept: null };
  }
  return { steps, kept: fs.existsSync(paths.home) ? paths.home : null };
}
