import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface BoundedSpawnOptions {
  cwd: string;
  env?: Record<string, string | undefined>;
  stdin?: string;
  timeoutMs?: number;
  maxStdoutBytes?: number;
  maxStderrBytes?: number;
  signal?: AbortSignal;
  onStdoutChunk?: (chunk: string) => void;
  detachedProcessGroup?: boolean;
}

export interface BoundedSpawnResult {
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  canceled: boolean;
  truncatedStdout: boolean;
  truncatedStderr: boolean;
  durationMs: number;
}

export function sanitizeDiagnostics(text: string): string {
  const home = os.homedir();
  let out = text;
  if (home && home.length > 1) {
    out = out.split(home).join('~');
  }
  out = out
    .replace(/\b(sk-[a-zA-Z0-9_-]{16,}|sk-ant-[a-zA-Z0-9_-]{16,}|ghp_[a-zA-Z0-9]{20,})\b/g, '[REDACTED_KEY]')
    .replace(/Bearer\s+[a-zA-Z0-9._-]{24,}/g, 'Bearer [REDACTED]');
  return out;
}

export function buildChildEnv(): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
    HOME: process.env.HOME,
    LANG: process.env.LANG ?? 'C.UTF-8',
    TERM: 'dumb',
    NO_COLOR: '1',
  };
}

export async function spawnBoundedSubprocess(
  command: string,
  args: string[],
  options: BoundedSpawnOptions,
): Promise<BoundedSpawnResult> {
  const started = Date.now();
  const timeoutMs = options.timeoutMs ?? 120_000;
  const maxStdoutBytes = options.maxStdoutBytes ?? 2 * 1024 * 1024;
  const maxStderrBytes = options.maxStderrBytes ?? 512 * 1024;
  const detached = options.detachedProcessGroup ?? true;

  return new Promise<BoundedSpawnResult>((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env ?? buildChildEnv(),
      shell: false,
      detached,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let truncatedStdout = false;
    let truncatedStderr = false;
    let timedOut = false;
    let canceled = false;
    let settled = false;
    let killTimer: NodeJS.Timeout | null = null;

    const terminateGroup = () => {
      try {
        if (detached && child.pid) {
          process.kill(-child.pid, 'SIGTERM');
        } else {
          child.kill('SIGTERM');
        }
      } catch {
        // process may already have exited
      }
      killTimer = setTimeout(() => {
        try {
          if (detached && child.pid) {
            process.kill(-child.pid, 'SIGKILL');
          } else {
            child.kill('SIGKILL');
          }
        } catch {
          // ignore
        }
      }, 2500);
      killTimer.unref();
    };

    const wallTimer = setTimeout(() => {
      timedOut = true;
      terminateGroup();
    }, timeoutMs);
    wallTimer.unref();

    const onAbort = () => {
      canceled = true;
      terminateGroup();
    };
    if (options.signal) {
      if (options.signal.aborted) {
        onAbort();
      } else {
        options.signal.addEventListener('abort', onAbort, { once: true });
      }
    }

    child.stdout?.on('data', (chunk: Buffer) => {
      if (stdoutBytes < maxStdoutBytes) {
        const remaining = maxStdoutBytes - stdoutBytes;
        const slice = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
        stdoutChunks.push(slice);
        stdoutBytes += slice.length;
        if (chunk.length > remaining) truncatedStdout = true;
        options.onStdoutChunk?.(slice.toString('utf8'));
      } else {
        truncatedStdout = true;
      }
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderrBytes < maxStderrBytes) {
        const remaining = maxStderrBytes - stderrBytes;
        const slice = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
        stderrChunks.push(slice);
        stderrBytes += slice.length;
        if (chunk.length > remaining) truncatedStderr = true;
      } else {
        truncatedStderr = true;
      }
    });

    // Always write explicit stdin (if any) and close immediately with EOF to avoid hanging subprocesses
    if (child.stdin) {
      child.stdin.on('error', () => {
        // ignore EPIPE if process exits early
      });
      if (options.stdin !== undefined) {
        child.stdin.end(options.stdin, 'utf8');
      } else {
        child.stdin.end();
      }
    }

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(wallTimer);
      if (killTimer) clearTimeout(killTimer);
      options.signal?.removeEventListener('abort', onAbort);
      reject(err);
    });

    child.on('close', (code, sig) => {
      if (settled) return;
      settled = true;
      clearTimeout(wallTimer);
      if (killTimer) clearTimeout(killTimer);
      options.signal?.removeEventListener('abort', onAbort);
      resolve({
        exitCode: code,
        signal: sig,
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr: Buffer.concat(stderrChunks).toString('utf8'),
        timedOut,
        canceled,
        truncatedStdout,
        truncatedStderr,
        durationMs: Date.now() - started,
      });
    });
  });
}

// --- Bubblewrap (bwrap) OS Containment ---

export interface SandboxExecOptions {
  workspaceDir: string;
  command: string;
  args: string[];
  timeoutMs?: number;
  allowNetwork?: boolean;
  /** Host folders shown read-only inside the workspace, such as an installed node_modules. `guest` is relative to it. */
  readOnlyMounts?: Array<{ host: string; guest: string }>;
  signal?: AbortSignal;
}

export type ContainmentKind = 'bubblewrap' | 'seatbelt' | 'none';

export interface SandboxVerificationReport {
  kind: ContainmentKind;
  verified: boolean;
  checks: Array<{ name: string; passed: boolean; detail: string }>;
}

/** PATH with the running tool first, so a shell started inside finds the same runtime. */
function sandboxPath(command: string): string {
  const own = path.isAbsolute(command) ? [path.dirname(command)] : [];
  return [...new Set([...own, ...(process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin').split(path.delimiter)])].join(path.delimiter);
}

function buildBwrapArgs(opts: SandboxExecOptions): string[] {
  const args: string[] = [
    '--die-with-parent',
    '--unshare-pid',
    '--unshare-ipc',
    '--unshare-uts',
  ];
  if (!opts.allowNetwork) {
    args.push('--unshare-net');
  }

  // Mount minimal read-only host runtime paths that exist
  const mounted = new Set<string>();
  const roBindIfExists = (p: string) => {
    const resolved = path.resolve(p);
    if (mounted.has(resolved) || !fs.existsSync(resolved)) return;
    mounted.add(resolved);
    args.push('--ro-bind', resolved, resolved);
  };

  const sysPaths = ['/nix', '/usr', '/bin', '/lib', '/lib64', '/etc', '/run/current-system'];
  for (const sysPath of sysPaths) {
    roBindIfExists(sysPath);
  }

  // If the executable lives outside standard system roots (e.g. GitHub Actions
  // /opt/hostedtoolcache/node/... or nvm/fnm runtime dirs), mount ONLY its
  // runtime prefix read-only without exposing $HOME or host credentials.
  if (path.isAbsolute(opts.command) && fs.existsSync(opts.command)) {
    const cmdReal = fs.realpathSync(opts.command);
    const coveredBySys = sysPaths.some((sp) => cmdReal === sp || cmdReal.startsWith(`${sp}/`));
    if (!coveredBySys) {
      roBindIfExists(toolRoot(path.dirname(cmdReal)));
      if (opts.command !== cmdReal) {
        roBindIfExists(path.dirname(opts.command));
      }
    }
  }

  args.push(
    '--proc', '/proc',
    '--dev', '/dev',
    '--tmpfs', '/tmp',
    '--tmpfs', '/var/tmp',
    '--bind', path.resolve(opts.workspaceDir), '/workspace',
    ...(opts.readOnlyMounts ?? []).filter((m) => fs.existsSync(m.host)).flatMap((m) => ['--ro-bind', path.resolve(m.host), `/workspace/${m.guest}`]),
    '--chdir', '/workspace',
    '--clearenv',
    '--setenv', 'PATH', sandboxPath(opts.command),
    '--setenv', 'HOME', '/tmp',
    '--setenv', 'TMPDIR', '/tmp',
    '--setenv', 'CI', '1',
    '--setenv', 'NO_COLOR', '1',
    '--',
    opts.command,
    ...opts.args,
  );

  return args;
}

/**
 * macOS containment through `sandbox-exec`. Apple marks the tool deprecated but
 * ships it, and other coding agents rely on it. Later rules win, but only among rules
 * for the same operation: `allow file-read*` does not undo `deny file-read-data`.
 */
export function buildSeatbeltProfile(opts: { workspace: string; tmp: string; home: string; hostTmp: string; readable: string[]; allowNetwork?: boolean }): string {
  const q = (p: string) => JSON.stringify(p);
  return [
    '(version 1)',
    '(allow default)',
    ...(opts.allowNetwork ? [] : ['(deny network*)']),
    '(deny file-write*)',
    `(deny file-read-data (subpath ${q(opts.home)}) (subpath ${q(opts.hostTmp)}) (subpath "/private/tmp"))`,
    // Names of temp files only, not their content.
    `(allow file-read-data (literal ${q(opts.hostTmp)}))`,
    ...opts.readable.map((p) => `(allow file-read* file-read-data (subpath ${q(p)}))`),
    `(allow file-read* file-read-data file-write* (subpath ${q(opts.workspace)}) (subpath ${q(opts.tmp)}))`,
    '(allow file-write* (literal "/dev/null") (literal "/dev/tty") (literal "/dev/stdout") (literal "/dev/stderr"))',
  ].join('\n');
}

/** The folder a runtime needs, unless that would show the user's own files. */
function toolRoot(binDir: string): string {
  const prefix = path.basename(binDir) === 'bin' ? path.dirname(binDir) : binDir;
  const home = os.homedir();
  const broad = prefix === '/' || home === prefix || home.startsWith(prefix + path.sep) || prefix === path.join(home, '.local');
  return broad ? binDir : prefix;
}

function runtimePrefix(command: string): string[] {
  if (!path.isAbsolute(command) || !fs.existsSync(command)) return [];
  return [toolRoot(path.dirname(fs.realpathSync(command)))];
}

async function runInSeatbelt(options: SandboxExecOptions): Promise<BoundedSpawnResult> {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'conclave-tmp-')));
  // The work runs in a copy below the temp folder. macOS resolves the current folder by
  // listing every parent, so the parents must be listable, and the home folder must not be.
  const workspace = path.join(tmp, 'work');
  try {
    fs.cpSync(fs.realpathSync(options.workspaceDir), workspace, { recursive: true, verbatimSymlinks: true });
    for (const mount of options.readOnlyMounts ?? []) {
      const link = path.join(workspace, mount.guest);
      if (!fs.existsSync(mount.host) || fs.existsSync(link)) continue;
      fs.symlinkSync(fs.realpathSync(mount.host), link);
    }
    const profile = buildSeatbeltProfile({
      workspace,
      tmp,
      home: fs.realpathSync(os.homedir()),
      hostTmp: fs.realpathSync(os.tmpdir()),
      readable: [...runtimePrefix(options.command), ...(options.readOnlyMounts ?? []).filter((m) => fs.existsSync(m.host)).map((m) => fs.realpathSync(m.host))],
      allowNetwork: options.allowNetwork,
    });
    return await spawnBoundedSubprocess('/usr/bin/sandbox-exec', ['-p', profile, options.command, ...options.args], {
      cwd: workspace,
      env: { PATH: sandboxPath(options.command), HOME: tmp, TMPDIR: tmp, CI: '1', NO_COLOR: '1', LANG: 'en_US.UTF-8' },
      timeoutMs: options.timeoutMs ?? 30_000,
      signal: options.signal,
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

export function platformContainment(platform: NodeJS.Platform = process.platform): ContainmentKind {
  return platform === 'linux' ? 'bubblewrap' : platform === 'darwin' ? 'seatbelt' : 'none';
}

/** Run a command with no network, no view of the home folder, and writes limited to the workspace. */
export async function runInSandbox(options: SandboxExecOptions): Promise<BoundedSpawnResult> {
  const kind = platformContainment();
  if (kind === 'seatbelt') return runInSeatbelt(options);
  if (kind === 'none') throw new Error('No containment is available on this operating system.');
  for (const mount of options.readOnlyMounts ?? []) {
    if (!fs.existsSync(mount.host)) continue;
    const at = path.join(options.workspaceDir, mount.guest);
    const st = fs.lstatSync(at, { throwIfNoEntry: false });
    if (st && !st.isDirectory()) fs.rmSync(at);
    fs.mkdirSync(at, { recursive: true });
  }
  return spawnBoundedSubprocess('bwrap', buildBwrapArgs(options), {
    cwd: options.workspaceDir,
    env: { PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin' },
    timeoutMs: options.timeoutMs ?? 30_000,
    signal: options.signal,
  });
}

let cachedReport: Promise<SandboxVerificationReport> | null = null;

/** The containment self-test, once per process: it cannot change while we run. */
export function containment(): Promise<SandboxVerificationReport> {
  return (cachedReport ??= verifySandboxContainment());
}

/**
 * Prove the boundary instead of assuming it: a probe inside the sandbox tries to
 * write outside, read the host's temp and home folders, and open a connection.
 */
export async function verifySandboxContainment(nodeExecutable = process.execPath): Promise<SandboxVerificationReport> {
  const kind = platformContainment();
  if (kind === 'none') {
    return { kind, verified: false, checks: [{ name: 'available', passed: false, detail: `No containment for ${process.platform}. Use WSL2 on Windows.` }] };
  }
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'conclave-probe-'));
  const canary = path.join(fs.realpathSync(os.tmpdir()), `conclave-canary-${process.pid}-${Date.now()}.txt`);
  try {
    fs.writeFileSync(canary, 'canary', { mode: 0o600 });
    const probe = `
      const fs = require('node:fs');
      const net = require('node:net');
      const blocked = (f) => { try { f(); return false; } catch { return true; } };
      const out = {
        write: !blocked(() => { process.cwd(); fs.writeFileSync('ok.txt', 'ok'); }),
        hostWrite: blocked(() => fs.writeFileSync(${JSON.stringify(`${canary}.escape`)}, 'x')) || !fs.existsSync(${JSON.stringify(canary)}),
        hostRead: blocked(() => fs.readFileSync(${JSON.stringify(canary)}, 'utf8')),
        home: blocked(() => fs.readdirSync(${JSON.stringify(os.homedir())})),
        net: false,
      };
      const done = () => { console.log(JSON.stringify(out)); process.exit(0); };
      const sock = net.createConnection({ host: '1.1.1.1', port: 443, timeout: 1500 });
      sock.on('connect', done);
      sock.on('error', () => { out.net = true; done(); });
      sock.on('timeout', () => { out.net = true; done(); });
    `;
    const res = await runInSandbox({ workspaceDir: work, command: nodeExecutable, args: ['-e', probe], timeoutMs: 10_000 });
    if (res.exitCode !== 0) {
      return { kind, verified: false, checks: [{ name: 'starts', passed: false, detail: sanitizeDiagnostics(res.stderr).slice(0, 300) || `exit ${res.exitCode}` }] };
    }
    const seen = JSON.parse(res.stdout.trim()) as Record<'write' | 'hostWrite' | 'hostRead' | 'home' | 'net', boolean>;
    const escaped = fs.existsSync(`${canary}.escape`);
    const checks = [
      { name: 'workspace is writable', passed: seen.write, detail: 'Generated code can write in its own folder' },
      { name: 'host writes blocked', passed: seen.hostWrite && !escaped, detail: 'It cannot write anywhere else' },
      { name: 'host temp files hidden', passed: seen.hostRead, detail: 'It cannot read other temp files' },
      { name: 'home folder hidden', passed: seen.home, detail: 'It cannot read your home folder' },
      { name: 'network blocked', passed: seen.net, detail: 'It cannot open connections' },
    ];
    return { kind, verified: checks.every((c) => c.passed), checks };
  } catch (err) {
    return { kind, verified: false, checks: [{ name: 'available', passed: false, detail: err instanceof Error ? sanitizeDiagnostics(err.message) : String(err) }] };
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
    fs.rmSync(canary, { force: true });
    fs.rmSync(`${canary}.escape`, { force: true });
  }
}
