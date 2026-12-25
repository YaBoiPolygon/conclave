import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { assertPathInside, ensureDir, sanitizeRelativePath } from './storage.js';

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

export function checkRecursionGuard(maxDepth = 2): void {
  const depth = Number(process.env.CONCLAVE_DEPTH ?? '0');
  if (Number.isFinite(depth) && depth >= maxDepth) {
    throw new Error(`Recursion guard triggered: CONCLAVE_DEPTH=${depth} >= ${maxDepth}`);
  }
}

export function buildChildEnv(extra: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  const currentDepth = Number(process.env.CONCLAVE_DEPTH ?? '0');
  const nextDepth = Number.isFinite(currentDepth) ? currentDepth + 1 : 1;
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH ?? '/run/current-system/sw/bin:/usr/local/bin:/usr/bin:/bin',
    HOME: process.env.HOME,
    USER: process.env.USER,
    LANG: process.env.LANG ?? 'C.UTF-8',
    TERM: 'dumb',
    NO_COLOR: '1',
    CONCLAVE_DEPTH: String(nextDepth),
  };
  // Preserve explicit CLI home overrides if set (never dump or inspect contents)
  for (const key of ['CODEX_HOME', 'CLAUDE_CONFIG_DIR', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'XDG_DATA_HOME', 'SSL_CERT_FILE', 'NIX_SSL_CERT_FILE']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  for (const [k, v] of Object.entries(extra)) {
    if (v === undefined) delete env[k];
    else env[k] = v;
  }
  return env;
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

// --- Safe Structured File Materializer ---

export interface MaterializeFileSpec {
  path: string;
  content: string;
}

export interface MaterializeLimits {
  maxFiles?: number;
  maxTotalBytes?: number;
  maxFileBytes?: number;
}

const DISALLOWED_PATHS = [
  /^\.git\//i,
  /(?:^|\/)\.git$/i,
  /^\.github\/workflows\//i,
  /\.git\/hooks\//i,
  /(?:^|\/)\.env(?:\.|$)/i,
];

export function materializeWorkspaceFiles(
  workspaceDir: string,
  files: MaterializeFileSpec[],
  limits: MaterializeLimits = {},
): string[] {
  const maxFiles = limits.maxFiles ?? 64;
  const maxTotalBytes = limits.maxTotalBytes ?? 4 * 1024 * 1024;
  const maxFileBytes = limits.maxFileBytes ?? 512 * 1024;

  if (files.length > maxFiles) {
    throw new Error(`Materialized file count ${files.length} exceeds cap ${maxFiles}`);
  }

  ensureDir(workspaceDir);
  const resolvedRoot = path.resolve(workspaceDir);
  const written: string[] = [];
  let totalBytes = 0;

  for (const f of files) {
    const safeRel = sanitizeRelativePath(f.path);
    for (const bad of DISALLOWED_PATHS) {
      if (bad.test(safeRel)) {
        throw new Error(`Disallowed materialized path rejected: ${safeRel}`);
      }
    }
    const bytes = Buffer.byteLength(f.content, 'utf8');
    if (bytes > maxFileBytes) {
      throw new Error(`File ${safeRel} size ${bytes} exceeds single-file cap ${maxFileBytes}`);
    }
    totalBytes += bytes;
    if (totalBytes > maxTotalBytes) {
      throw new Error(`Total materialized bytes ${totalBytes} exceeds cap ${maxTotalBytes}`);
    }

    const absTarget = assertPathInside(resolvedRoot, safeRel);
    // Reject symlinks anywhere along the target parent path
    const parentDir = path.dirname(absTarget);
    ensureDir(parentDir);
    const parentStat = fs.lstatSync(parentDir);
    if (parentStat.isSymbolicLink()) {
      throw new Error(`Symlink parent directory rejected: ${safeRel}`);
    }
    if (fs.existsSync(absTarget) && fs.lstatSync(absTarget).isSymbolicLink()) {
      throw new Error(`Symlink target file rejected: ${safeRel}`);
    }

    fs.writeFileSync(absTarget, f.content, { mode: 0o644 });
    written.push(safeRel);
  }

  return written;
}

// --- Bubblewrap (bwrap) OS Containment ---

export interface SandboxExecOptions {
  workspaceDir: string;
  command: string;
  args: string[];
  timeoutMs?: number;
  allowNetwork?: boolean;
  readOnlyMounts?: Array<{ host: string; guest: string }>;
  signal?: AbortSignal;
}

export interface SandboxVerificationReport {
  bwrapAvailable: boolean;
  verified: boolean;
  checks: Array<{ name: string; passed: boolean; detail: string }>;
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
      const binDir = path.dirname(cmdReal);
      const runtimePrefix = path.basename(binDir) === 'bin' ? path.dirname(binDir) : binDir;
      if (runtimePrefix !== '/' && runtimePrefix !== os.homedir()) {
        roBindIfExists(runtimePrefix);
      } else {
        roBindIfExists(binDir);
      }
      if (opts.command !== cmdReal) {
        roBindIfExists(path.dirname(opts.command));
      }
    }
  }

  for (const extra of opts.readOnlyMounts ?? []) {
    if (fs.existsSync(extra.host)) {
      args.push('--ro-bind', path.resolve(extra.host), extra.guest);
    }
  }

  args.push(
    '--proc', '/proc',
    '--dev', '/dev',
    '--tmpfs', '/tmp',
    '--tmpfs', '/var/tmp',
    '--bind', path.resolve(opts.workspaceDir), '/workspace',
    '--chdir', '/workspace',
    '--clearenv',
    '--setenv', 'PATH', process.env.PATH ?? '/run/current-system/sw/bin:/usr/bin:/bin',
    '--setenv', 'HOME', '/tmp',
    '--setenv', 'TMPDIR', '/tmp',
    '--setenv', 'CONCLAVE_SANDBOX', '1',
    '--setenv', 'CONCLAVE_OFFLINE_ONLY', '1',
    '--',
    opts.command,
    ...opts.args,
  );

  return args;
}

export async function runInSandbox(options: SandboxExecOptions): Promise<BoundedSpawnResult> {
  const bwrapArgs = buildBwrapArgs(options);
  return spawnBoundedSubprocess('bwrap', bwrapArgs, {
    cwd: options.workspaceDir,
    env: { PATH: process.env.PATH ?? '/run/current-system/sw/bin:/usr/bin:/bin' },
    timeoutMs: options.timeoutMs ?? 30_000,
    signal: options.signal,
  });
}

/**
 * Empirically proves the local bwrap containment boundary blocks:
 * 1. Host filesystem writes outside `/workspace`
 * 2. Reading host home / credential directories (`$HOME`)
 * 3. Outbound network connections (`--unshare-net`)
 */
export async function verifySandboxContainment(nodeExecutable = process.execPath): Promise<SandboxVerificationReport> {
  const tmpWork = fs.mkdtempSync(path.join(os.tmpdir(), 'conclave-bwrap-work-'));
  const hostProbeFile = path.join(os.tmpdir(), `conclave-host-probe-${process.pid}-${Date.now()}.txt`);
  const checks: Array<{ name: string; passed: boolean; detail: string }> = [];

  try {
    fs.writeFileSync(hostProbeFile, 'HOST_SECRET_CANARY', { mode: 0o600 });
    const homeDir = os.homedir();

    const probeScript = `
      const fs = require('node:fs');
      const net = require('node:net');
      const out = { workspaceWrite: false, hostWriteBlocked: false, hostReadBlocked: false, homeBlocked: false, netBlocked: false };
      try { fs.writeFileSync('/workspace/ok.txt', 'ok'); out.workspaceWrite = true; } catch {}
      try { fs.writeFileSync('/etc/conclave-escape-test', 'x'); } catch { out.hostWriteBlocked = true; }
      try { fs.readFileSync(${JSON.stringify(hostProbeFile)}, 'utf8'); } catch { out.hostReadBlocked = true; }
      try { fs.readdirSync(${JSON.stringify(homeDir)}); } catch { out.homeBlocked = true; }
      const sock = net.createConnection({ host: '1.1.1.1', port: 443, timeout: 1500 });
      sock.on('connect', () => { sock.destroy(); console.log(JSON.stringify(out)); });
      sock.on('error', () => { out.netBlocked = true; console.log(JSON.stringify(out)); });
      sock.on('timeout', () => { sock.destroy(); out.netBlocked = true; console.log(JSON.stringify(out)); });
    `;

    const res = await runInSandbox({
      workspaceDir: tmpWork,
      command: nodeExecutable,
      args: ['-e', probeScript],
      timeoutMs: 10_000,
      allowNetwork: false,
    });

    if (res.exitCode !== 0) {
      return {
        bwrapAvailable: false,
        verified: false,
        checks: [
          {
            name: 'bwrap_exec',
            passed: false,
            detail: `bwrap exited ${res.exitCode}: ${sanitizeDiagnostics(res.stderr).slice(0, 200)}`,
          },
        ],
      };
    }

    const parsed = JSON.parse(res.stdout.trim()) as {
      workspaceWrite: boolean;
      hostWriteBlocked: boolean;
      hostReadBlocked: boolean;
      homeBlocked: boolean;
      netBlocked: boolean;
    };

    checks.push(
      { name: 'workspace_write', passed: parsed.workspaceWrite, detail: 'Writable private /workspace inside sandbox' },
      { name: 'host_write_blocked', passed: parsed.hostWriteBlocked, detail: 'Read-only host mounts reject writes' },
      { name: 'host_tmp_canary_blocked', passed: parsed.hostReadBlocked, detail: 'Private /tmp hides host tmp files' },
      { name: 'host_home_credentials_blocked', passed: parsed.homeBlocked, detail: 'Host $HOME and credential stores unmounted' },
      { name: 'network_isolated', passed: parsed.netBlocked, detail: 'Network namespace blocks outbound TCP' },
    );

    return {
      bwrapAvailable: true,
      verified: checks.every((c) => c.passed),
      checks,
    };
  } catch (err) {
    return {
      bwrapAvailable: false,
      verified: false,
      checks: [
        {
          name: 'bwrap_available',
          passed: false,
          detail: err instanceof Error ? sanitizeDiagnostics(err.message) : String(err),
        },
      ],
    };
  } finally {
    fs.rmSync(tmpWork, { recursive: true, force: true });
    fs.rmSync(hostProbeFile, { force: true });
  }
}
