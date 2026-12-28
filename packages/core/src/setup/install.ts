import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { migrateDataDir } from '../council/prefs.js';
import { ensureDir, getConclavePaths, readJsonIfExists, resolveConclaveHome, sha256Hex, writeJsonAtomic } from '../storage.js';
import { VERSION } from '../version.js';
import { editJsonServer, editTomlServer, hasForeignToml, readJsonServer, type Entry } from './edit.js';
import { detectT3, mcpTargets, realEnv, skillTargets, type ConfigTarget, type SetupEnv, type T3Setup } from './t3.js';

export const SERVER_NAME = 'conclave';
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
  /** What each edited file looked like, so that uninstall can put it back exactly. */
  originals?: Record<string, Original>;
  /** Hash of each skill file as written, to notice the user's own edits. */
  skillHashes?: Record<string, string>;
}

export interface Original {
  /** The untouched copy; null if there was no file. */
  backup: string | null;
  /** Hash of the file as install left it. While it matches, nobody else has changed the file. */
  installed: string;
  addedList: boolean;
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

function backup(file: string, dir: string): string | null {
  if (!fs.existsSync(file)) return null;
  ensureDir(dir);
  const name = file.replace(/[^A-Za-z0-9.-]+/g, '_').replace(/^_/, '');
  let target = path.join(dir, name);
  for (let i = 2; fs.existsSync(target); i++) target = path.join(dir, `${name}.${i}`);
  fs.copyFileSync(file, target);
  fs.chmodSync(target, 0o600);
  return target;
}

/** Replace a file in one step, through symlinks (dotfile managers use them), keeping its permissions. */
function replaceFile(file: string, content: string | Buffer): void {
  // A link may point at a file that does not exist yet; the link itself stays.
  const link = fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink();
  const target = fs.existsSync(file) ? fs.realpathSync(file) : link ? path.resolve(path.dirname(file), fs.readlinkSync(file)) : file;
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const mode = fs.existsSync(target) ? fs.statSync(target).mode & 0o777 : 0o600;
  const tmp = `${target}.conclave-${process.pid}`;
  try {
    fs.writeFileSync(tmp, content, { mode });
    fs.chmodSync(tmp, mode);
    fs.renameSync(tmp, target);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

const hashOf = (file: string) => (fs.existsSync(file) ? sha256Hex(fs.readFileSync(file)) : null);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

interface EditContext {
  backups: string;
  /** Script paths this installation registered, now or earlier. Anything else is someone else's server. */
  owned: string[];
  originals: Record<string, Original>;
}

/** Add, refresh or remove one entry. The rest of the file is not rewritten. */
function editConfig(target: ConfigTarget, entry: Entry | null, ctx: EditContext): Step {
  const what = `MCP server for ${target.agent}`;
  const done = (status: Step['status'], detail?: string): Step => ({ what, path: target.path, status, ...(detail ? { detail } : {}) });
  try {
    const exists = fs.existsSync(target.path);
    const known = ctx.originals[target.path];
    if (!entry && !exists) {
      delete ctx.originals[target.path];
      return done('unchanged');
    }
    const old = exists ? fs.readFileSync(target.path, 'utf8') : '';
    const untouched = known !== undefined && hashOf(target.path) === known.installed;
    if (!entry && untouched && (known.backup === null || fs.existsSync(known.backup))) {
      if (known.backup === null) fs.rmSync(fs.realpathSync(target.path));
      else replaceFile(target.path, fs.readFileSync(known.backup));
      delete ctx.originals[target.path];
      return done('removed');
    }

    let next: string;
    let had: boolean;
    let addedList = known?.addedList ?? false;
    if (target.format === 'toml') {
      if (hasForeignToml(old, SERVER_NAME)) return done(entry ? 'failed' : 'unchanged', entry ? `It already has its own [mcp_servers.${SERVER_NAME}]. Remove that section and run install again.` : undefined);
      next = editTomlServer(old, SERVER_NAME, entry);
      had = editTomlServer(old, SERVER_NAME, null) !== old;
    } else {
      const { entry: current, hasList } = readJsonServer(old, SERVER_NAME);
      const args = typeof current === 'object' && current !== null ? (current as { args?: unknown }).args : null;
      const ours = Array.isArray(args) && args.length === 2 && args[1] === 'mcp' && ctx.owned.includes(String(args[0]));
      if (entry && current !== undefined && !ours) return done('failed', `It already has another server named "${SERVER_NAME}". Rename or remove it and run install again.`);
      if (!entry && !ours) return done('unchanged');
      had = current !== undefined;
      if (!had) addedList = !hasList;
      // Keep fields the user or T3 added, such as "enabled": false.
      const full = entry ? { ...(current as object | undefined), ...entry, ...(target.agent === 'Claude' ? { type: 'stdio' } : {}) } : null;
      if (full && same(full, current)) return done('unchanged');
      next = editJsonServer(old, SERVER_NAME, full, addedList);
    }
    if (next === old) return done('unchanged');
    const copy = backup(target.path, ctx.backups);
    replaceFile(target.path, next);
    if (!entry) {
      delete ctx.originals[target.path];
      return done('removed');
    }
    // The first original stays the right one only while the file is as install left it.
    if (!had || (known && untouched)) ctx.originals[target.path] = { backup: had ? known!.backup : copy, installed: hashOf(target.path)!, addedList };
    else ctx.originals[target.path] = { backup: null, installed: 'changed since', addedList };
    return done(had ? 'updated' : 'added');
  } catch (err) {
    return done('failed', `${err instanceof Error ? err.message : err} The file was left alone.`);
  }
}

/** A data folder is only ours if it is empty, or carries our mark. A shared folder must not be filled or cleaned. */
function checkHome(home: string): void {
  const known = ['version.json', 'install.json', 'catalog.json', 'runs', 'quota'];
  const user = path.resolve(os.homedir());
  const names = fs.existsSync(home) ? fs.readdirSync(home) : [];
  if (home === path.parse(home).root || user === home || user.startsWith(home + path.sep) || (names.length > 0 && !names.some((n) => known.includes(n)))) {
    throw new Error(`${home} holds other files, so Conclave will not use it. Point CONCLAVE_HOME at an empty folder of its own.`);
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
  checkHome(paths.home);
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
    try {
      fs.renameSync(staging, paths.app);
    } catch (err) {
      if (fs.existsSync(previous)) fs.renameSync(previous, paths.app);
      throw err;
    }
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
  const ctx: EditContext = { backups, owned: [paths.entry, ...(old?.args.slice(0, 1) ?? [])], originals: { ...old?.originals } };
  const working = configs.filter((target) => {
    const step = editConfig(target, entry, ctx);
    steps.push(step);
    return step.status !== 'failed' || old?.configs.some((c) => c.path === target.path);
  });
  // After a T3 update the server moves from each agent's file to T3's own. The old place is
  // cleared once the new one works, and stays on record until it really is clear.
  const stale = (old?.configs ?? []).filter((c) => !configs.some((x) => x.path === c.path));
  const replaced = steps.every((x) => !x.what.startsWith('MCP') || x.status !== 'failed');
  const remaining = stale.filter((c) => {
    if (!replaced) return true;
    const step = editConfig(c, null, ctx);
    steps.push(step);
    return step.status === 'failed';
  });

  const skills = skillTargets(t3, where);
  const hashes: Record<string, string> = {};
  const text = fs.readFileSync(path.join(paths.app, 'skill', 'SKILL.md'), 'utf8');
  const placed: string[] = [];
  for (const { agent, dir } of skills) {
    const what = `Skill for ${agent}`;
    const file = path.join(dir, 'SKILL.md');
    const before = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
    const mine = before === null || before === text || Boolean(old?.skills.includes(dir));
    if (!mine) {
      steps.push({ what, path: file, status: 'failed', detail: 'Another skill named "conclave" is already there. Move it away and run install again.' });
      continue;
    }
    try {
      if (before !== null && before !== text && sha256Hex(before) !== old?.skillHashes?.[dir]) backup(file, backups);
      if (before !== text) {
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(file, text);
      }
      placed.push(dir);
      hashes[dir] = sha256Hex(text);
      steps.push({ what, path: file, status: before === null ? 'added' : before === text ? 'unchanged' : 'updated' });
    } catch (err) {
      steps.push({ what, path: file, status: 'failed', detail: err instanceof Error ? err.message : String(err) });
    }
  }
  if (configs.length === 0) warnings.push('No agent that T3 Code runs was found. Add a provider in T3 Settings, then run install again.');

  writeJsonAtomic(paths.manifest, { schemaVersion: 1, version: VERSION, installedAt: new Date().toISOString(), command: entry.command, args: entry.args, configs: [...working, ...remaining], skills: [...new Set([...placed, ...(old?.skills ?? [])])], link, originals: ctx.originals, skillHashes: { ...old?.skillHashes, ...hashes } } satisfies InstallManifest);
  return { t3, steps, warnings, ok: steps.every((s) => s.status !== 'failed') && configs.length > 0 };
}

export function uninstall(options: { conclaveHome?: string; purge?: boolean }): { steps: Step[]; kept: string | null } {
  const paths = appPaths(options.conclaveHome);
  const manifest = readJsonIfExists<InstallManifest>(paths.manifest);
  // Without the record of an install there is nothing here that is known to be ours.
  if (manifest?.schemaVersion !== 1) return { steps: [], kept: fs.existsSync(paths.home) ? paths.home : null };
  const steps: Step[] = [];
  const ctx: EditContext = { backups: path.join(paths.backups, new Date().toISOString().replace(/[:.]/g, '-')), owned: [paths.entry, ...manifest.args.slice(0, 1)], originals: { ...manifest.originals } };
  for (const target of manifest.configs) steps.push(editConfig(target, null, ctx));
  for (const dir of manifest.skills) {
    const file = path.join(dir, 'SKILL.md');
    if (!fs.existsSync(file)) continue;
    const text = fs.readFileSync(file, 'utf8');
    const written = manifest.skillHashes?.[dir];
    if (written ? sha256Hex(text) !== written : !/^name: conclave$/m.test(text)) {
      steps.push({ what: 'Skill', path: dir, status: 'unchanged', detail: 'You changed it, so it was left there.' });
      continue;
    }
    fs.rmSync(file);
    if (fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
    steps.push({ what: 'Skill', path: dir, status: 'removed' });
  }
  const failed = manifest.configs.filter((c) => steps.some((x) => x.path === c.path && x.status === 'failed'));
  if (failed.length > 0) {
    // Those files still start Conclave, so the app, the record and the backups stay until they are clean.
    writeJsonAtomic(paths.manifest, { ...manifest, configs: failed, skills: [], originals: ctx.originals } satisfies InstallManifest);
    return { steps, kept: paths.home };
  }
  if (manifest.link && fs.lstatSync(manifest.link, { throwIfNoEntry: false })?.isSymbolicLink() && fs.readlinkSync(manifest.link) === paths.bin) {
    fs.rmSync(manifest.link);
    steps.push({ what: 'Terminal command', path: manifest.link, status: 'removed' });
  }
  const remove = (what: string, p: string) => {
    if (!fs.existsSync(p)) return;
    fs.rmSync(p, { recursive: true, force: true });
    steps.push({ what, path: p, status: 'removed' });
  };
  const dropIfEmpty = (dir: string) => fs.existsSync(dir) && fs.readdirSync(dir).length === 0 && fs.rmdirSync(dir);
  remove('App files', paths.app);
  remove('App files', paths.bin);
  dropIfEmpty(path.dirname(paths.bin));
  remove('App files', paths.manifest);
  if (options.purge) {
    // Only what Conclave makes, by name. Anything else in the folder is not ours.
    const data = getConclavePaths(paths.home);
    for (const p of [data.runsDir, data.radarDir, data.catalogPath, data.preferencesPath, data.usagePath, data.auditPath, data.versionPath, paths.backups, path.join(paths.home, 'cards'), path.join(paths.home, 'legacy-v1'), path.join(paths.home, '.usage.lock')]) remove('Runs, preferences and backups', p);
    dropIfEmpty(paths.home);
  }
  return { steps, kept: fs.existsSync(paths.home) ? paths.home : null };
}
