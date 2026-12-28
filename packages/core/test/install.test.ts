import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { appPaths, detectT3, doctor, install, uninstall, type SetupEnv } from '../src/index.js';

const temp: string[] = [];
afterEach(() => temp.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

/** A made-up user's home folder. */
function user(files: Record<string, string>, t3VersionText: string | null = 't3 v0.1.8') {
  const userHome = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'conclave-user-')));
  temp.push(userHome);
  const put = (rel: string, body: string) => {
    fs.mkdirSync(path.dirname(path.join(userHome, rel)), { recursive: true });
    fs.writeFileSync(path.join(userHome, rel), body);
  };
  for (const [f, body] of Object.entries(files)) put(f, body);
  put('src/conclave.mjs', '// app');
  put('src/skill/SKILL.md', fs.readFileSync(path.resolve('skill/SKILL.md'), 'utf8'));
  put('deps/playwright-core/package.json', '{}');
  put('deps/axe-core/package.json', '{}');
  const where: SetupEnv = { userHome, env: { PATH: '' }, t3VersionText };
  const conclaveHome = path.join(userHome, '.conclave');
  const go = () => install({ where, conclaveHome, sourceDir: path.join(userHome, 'src'), resolveDependency: (n) => path.join(userHome, 'deps', n), nodePath: process.execPath });
  const read = (rel: string) => fs.readFileSync(path.join(userHome, rel), 'utf8');
  return { userHome, where, conclaveHome, go, read, put, has: (rel: string) => fs.existsSync(path.join(userHome, rel)) };
}
const settings = (extra: object = {}) => JSON.stringify({ favorites: ['x'], providerInstances: { claudeAgent: { driver: 'claudeAgent' }, codex: { driver: 'codex' } }, ...extra }, null, 2) + '\n';
const oldT3 = {
  '.t3/userdata/settings.json': settings(),
  '.claude.json': '{\n    "numStartups": 3,\n    "mcpServers": {\n        "other": {\n            "command": "x"\n        }\n    }\n}',
  '.codex/config.toml': 'model = "gpt"\n\n[mcp_servers.other]\ncommand = "x"\n',
};

describe('install', () => {
  it('uses T3’s own server list when this T3 has one', async () => {
    const u = user({ '.t3/userdata/settings.json': settings(), '.claude.json': '{}' }, 't3 v0.1.18');
    const r = await u.go();
    expect(r.ok, JSON.stringify(r.steps)).toBe(true);
    const s = JSON.parse(u.read('.t3/userdata/settings.json'));
    expect(s.favorites).toEqual(['x']);
    expect(s.mcpServers.conclave.args).toEqual([appPaths(u.conclaveHome).entry, 'mcp']);
    expect(u.read('.claude.json')).toBe('{}');
    expect(u.has('.claude/skills/conclave/SKILL.md')).toBe(true);
    expect(u.has('.codex/skills/conclave/SKILL.md')).toBe(true);
    expect(u.has('.gemini')).toBe(false);
  });

  it('edits each agent’s file on older T3, twice without change, and undoes it byte for byte', async () => {
    const u = user(oldT3);
    await u.go();
    const first = [u.read('.claude.json'), u.read('.codex/config.toml')];
    expect(JSON.parse(first[0]!).mcpServers).toMatchObject({ other: { command: 'x' }, conclave: { type: 'stdio' } });
    expect(first[1]).toContain('[mcp_servers.conclave]');
    const again = await u.go();
    expect([u.read('.claude.json'), u.read('.codex/config.toml')]).toEqual(first);
    expect(again.steps.filter((s) => s.what.startsWith('MCP')).every((s) => s.status === 'unchanged')).toBe(true);
    expect(fs.readdirSync(path.join(u.conclaveHome, 'backups'))).toHaveLength(1);
    const gone = uninstall({ conclaveHome: u.conclaveHome });
    expect(u.read('.claude.json')).toBe(oldT3['.claude.json']);
    expect(u.read('.codex/config.toml')).toBe(oldT3['.codex/config.toml']);
    expect(u.has('.claude/skills/conclave')).toBe(false);
    expect(gone.kept).toBe(u.conclaveHome);
    expect(u.has('.conclave/app')).toBe(false);
  });

  it('moves from agent files to T3’s list after a T3 update', async () => {
    const u = user(oldT3);
    await u.go();
    u.where.t3VersionText = 't3 v0.1.20';
    await u.go();
    expect(u.read('.claude.json')).toBe(oldT3['.claude.json']);
    expect(u.read('.codex/config.toml')).toBe(oldT3['.codex/config.toml']);
    expect(JSON.parse(u.read('.t3/userdata/settings.json')).mcpServers.conclave).toBeTruthy();
  });

  it('finds extra Claude and Codex homes of further accounts', async () => {
    const u = user({
      '.t3/userdata/settings.json': JSON.stringify({
        providerInstances: {
          a: { driver: 'claudeAgent', config: { homePath: '~/claude-two' } },
          b: { driver: 'codex', environment: [{ name: 'CODEX_HOME', value: '~/codex-two' }] },
          off: { driver: 'codex', enabled: false, config: { homePath: '~/codex-off' } },
        },
      }),
    });
    await u.go();
    expect(u.has('claude-two/.claude.json')).toBe(true);
    expect(u.has('claude-two/skills/conclave/SKILL.md')).toBe(true);
    expect(u.has('codex-two/config.toml')).toBe(true);
    expect(u.has('codex-off')).toBe(false);
  });

  it('leaves broken files and foreign entries alone, and says so', async () => {
    const u = user({ ...oldT3, '.claude.json': '{ broken', '.codex/config.toml': '[mcp_servers.conclave]\ncommand = "mine"\n' });
    const r = await u.go();
    expect(r.ok).toBe(false);
    expect(r.steps.filter((s) => s.status === 'failed')).toHaveLength(2);
    expect(u.read('.claude.json')).toBe('{ broken');
    expect(u.read('.codex/config.toml')).toBe('[mcp_servers.conclave]\ncommand = "mine"\n');
  });

  it('writes through a symlinked config and keeps its permissions', async () => {
    const u = user({ ...oldT3, 'dotfiles/claude.json': '{}' });
    fs.rmSync(path.join(u.userHome, '.claude.json'));
    fs.chmodSync(path.join(u.userHome, 'dotfiles/claude.json'), 0o640);
    fs.symlinkSync(path.join(u.userHome, 'dotfiles/claude.json'), path.join(u.userHome, '.claude.json'));
    await u.go();
    expect(fs.lstatSync(path.join(u.userHome, '.claude.json')).isSymbolicLink()).toBe(true);
    expect(u.read('dotfiles/claude.json')).toContain('conclave');
    expect(fs.statSync(path.join(u.userHome, 'dotfiles/claude.json')).mode & 0o777).toBe(0o640);
  });

  it('says so when T3 is missing', async () => {
    const u = user({}, null);
    expect((await detectT3(u.where)).found).toBe(false);
    const r = await u.go();
    expect(r.ok).toBe(false);
    expect(r.warnings.join()).toMatch(/not found/);
  });

  it('doctor passes after install and names a removed skill', { timeout: 60_000 }, async () => {
    const u = user(oldT3);
    await u.go();
    const bad = async () => (await doctor({ home: u.conclaveHome, where: u.where })).filter((f) => f.status === 'fail').map((f) => f.name);
    expect(await bad()).toEqual([]);
    fs.rmSync(path.join(u.userHome, '.codex/skills/conclave/SKILL.md'));
    expect(await bad()).toEqual(['Skill for Codex']);
  });
});
