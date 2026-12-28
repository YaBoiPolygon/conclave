import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnBoundedSubprocess } from '../sandbox.js';
import { parseT3Version } from '../council/usage.js';

/** What this machine has: T3 Code, and the homes of the agents it runs. */
export interface T3Setup {
  home: string;
  settingsPath: string;
  found: boolean;
  version: string | null;
  /** From this version T3 hands its own MCP list to every agent. */
  sharesMcpServers: boolean;
  settingsError: string | null;
  drivers: string[];
  claudeHomes: Array<{ config: string; skills: string }>;
  codexHomes: string[];
}

export interface SetupEnv {
  userHome: string;
  env: NodeJS.ProcessEnv;
  /** Injected in tests. */
  t3VersionText?: string | null;
}
export const realEnv = (): SetupEnv => ({ userHome: os.homedir(), env: process.env });

export const SHARED_MCP_SINCE = [0, 1, 14] as const;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export async function detectT3(where: SetupEnv = realEnv()): Promise<T3Setup> {
  const { userHome, env } = where;
  const expand = (p: string) => path.resolve(p.replace(/^~(?=$|[/\\])/, userHome));
  const home = env.T3CODE_HOME ? expand(env.T3CODE_HOME) : path.join(userHome, '.t3');
  const settingsPath = path.join(home, 'userdata', 'settings.json');
  let settings: Record<string, unknown> = {};
  let settingsError: string | null = null;
  if (fs.existsSync(settingsPath)) {
    try {
      const raw = JSON.parse(fs.readFileSync(settingsPath, 'utf8')) as unknown;
      if (isRecord(raw)) settings = raw;
      else settingsError = 'It is not a JSON object.';
    } catch (err) {
      settingsError = err instanceof Error ? err.message : String(err);
    }
  }

  const versions: Array<[number, number, number]> = [];
  const note = (text: string | null | undefined) => {
    const v = text ? parseT3Version(text) : null;
    if (v) versions.push(v);
  };
  try {
    note(fs.readFileSync(path.join(home, 'userdata', 'desktop-last-started-version'), 'utf8'));
  } catch {
    // Only the desktop app writes this.
  }
  if (where.t3VersionText !== undefined) note(where.t3VersionText);
  else {
    try {
      const res = await spawnBoundedSubprocess('t3', ['--version'], { cwd: userHome, env, timeoutMs: 10_000 });
      if (res.exitCode === 0) note(res.stdout);
    } catch {
      // The desktop app does not put t3 on PATH.
    }
  }
  // The older of two installs decides, because a setting it ignores would look like a broken install.
  const version = versions.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2])[0] ?? null;
  const shares = version !== null && (version[0] - SHARED_MCP_SINCE[0] || version[1] - SHARED_MCP_SINCE[1] || version[2] - SHARED_MCP_SINCE[2]) >= 0;

  const instances = Object.values(isRecord(settings.providerInstances) ? settings.providerInstances : {}).filter(isRecord).filter((i) => i.enabled !== false);
  const drivers = new Set(instances.map((i) => String(i.driver ?? '')).filter(Boolean));
  // T3 also runs the agents it finds without listing them in its settings.
  const present = (dir: string) => fs.existsSync(path.join(userHome, dir));
  const fromEnv = (name: string) => (env[name]?.trim() && fs.existsSync(expand(env[name].trim())) ? expand(env[name].trim()) : null);
  const claudeDir = fromEnv('CLAUDE_CONFIG_DIR');
  const codexDir = fromEnv('CODEX_HOME');
  if (claudeDir || present('.claude') || present('.claude.json')) drivers.add('claudeAgent');
  if (codexDir || present('.codex')) drivers.add('codex');
  if (present('.gemini')) drivers.add('antigravity');
  if (present('.cursor')) drivers.add('cursor');
  if (present('.fx')) drivers.add('fx');
  if (present('.copilot')) drivers.add('githubCopilot');
  if (present('.kiro')) drivers.add('kiro');

  const variable = (instance: Record<string, unknown>, name: string) => {
    const list = Array.isArray(instance.environment) ? instance.environment.filter(isRecord) : [];
    const value = list.findLast((e) => e.name === name)?.value ?? env[name];
    return typeof value === 'string' && value.trim() ? value.trim() : null;
  };
  const configured = (instance: Record<string, unknown>) => {
    const p = isRecord(instance.config) ? instance.config.homePath : null;
    return typeof p === 'string' && p.trim() ? p.trim() : null;
  };
  const claude = new Map<string, { config: string; skills: string }>();
  const codex = new Set<string>();
  for (const i of instances) {
    if (i.driver === 'claudeAgent') {
      const dir = configured(i) ?? variable(i, 'CLAUDE_CONFIG_DIR');
      const folder = dir ? expand(dir) : path.join(userHome, '.claude');
      claude.set(folder, { config: dir ? path.join(folder, '.claude.json') : path.join(userHome, '.claude.json'), skills: path.join(folder, 'skills') });
    }
    if (i.driver === 'codex') codex.add(expand(configured(i) ?? variable(i, 'CODEX_HOME') ?? path.join(userHome, '.codex')));
  }
  if (claude.size === 0 && drivers.has('claudeAgent')) claude.set('default', claudeDir ? { config: path.join(claudeDir, '.claude.json'), skills: path.join(claudeDir, 'skills') } : { config: path.join(userHome, '.claude.json'), skills: path.join(userHome, '.claude', 'skills') });
  if (codex.size === 0 && drivers.has('codex')) codex.add(codexDir ?? path.join(userHome, '.codex'));

  return {
    home,
    settingsPath,
    found: fs.existsSync(path.join(home, 'userdata')),
    version: version?.join('.') ?? null,
    sharesMcpServers: shares,
    settingsError,
    drivers: [...drivers].sort(),
    claudeHomes: [...claude.values()],
    codexHomes: [...codex],
  };
}

export interface ConfigTarget {
  agent: string;
  path: string;
  format: 'json' | 'toml';
}

/** Where the MCP server has to be registered, given this T3 version. */
export function mcpTargets(t3: T3Setup, where: SetupEnv = realEnv()): ConfigTarget[] {
  if (t3.sharesMcpServers) return [{ agent: 'T3 Code (all agents)', path: t3.settingsPath, format: 'json' }];
  const at = (...p: string[]) => path.join(where.userHome, ...p);
  const has = (d: string) => t3.drivers.includes(d);
  return [
    ...t3.claudeHomes.map((h) => ({ agent: 'Claude', path: h.config, format: 'json' as const })),
    ...t3.codexHomes.map((h) => ({ agent: 'Codex', path: path.join(h, 'config.toml'), format: 'toml' as const })),
    ...(has('antigravity') ? [{ agent: 'Antigravity', path: at('.gemini', 'config', 'mcp_config.json'), format: 'json' as const }] : []),
    ...(has('cursor') ? [{ agent: 'Cursor', path: at('.cursor', 'mcp.json'), format: 'json' as const }] : []),
    ...(has('kiro') ? [{ agent: 'Kiro', path: at('.kiro', 'settings', 'mcp.json'), format: 'json' as const }] : []),
    ...(has('githubCopilot') ? [{ agent: 'GitHub Copilot', path: at('.copilot', 'mcp-config.json'), format: 'json' as const }] : []),
    ...(has('fx') ? [{ agent: 'fx', path: at('.fx', 'mcp.json'), format: 'json' as const }] : []),
  ];
}

export function skillTargets(t3: T3Setup, where: SetupEnv = realEnv()): Array<{ agent: string; dir: string }> {
  const at = (...p: string[]) => path.join(where.userHome, ...p);
  const has = (d: string) => t3.drivers.includes(d);
  return [
    ...t3.claudeHomes.map((h) => ({ agent: 'Claude', dir: path.join(h.skills, 'conclave') })),
    ...t3.codexHomes.map((h) => ({ agent: 'Codex', dir: path.join(h, 'skills', 'conclave') })),
    ...(has('antigravity') ? [{ agent: 'Antigravity', dir: at('.gemini', 'config', 'skills', 'conclave') }] : []),
    // Cursor also reads the Claude and Codex folders; its own is only needed without them.
    ...(has('cursor') && t3.claudeHomes.length + t3.codexHomes.length === 0 ? [{ agent: 'Cursor', dir: at('.cursor', 'skills', 'conclave') }] : []),
  ];
}
