import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface ConclavePaths {
  home: string;
  radarDir: string;
  radarRawDir: string;
  radarSnapshotsDir: string;
  radarLatestPath: string;
  radarHistoryPath: string;
  radarHealthPath: string;
  runsDir: string;
  catalogPath: string;
  preferencesPath: string;
  usagePath: string;
  auditPath: string;
  versionPath: string;
}

export function resolveConclaveHome(overrideHome?: string): string {
  if (overrideHome) return path.resolve(overrideHome);
  if (process.env.CONCLAVE_HOME) return path.resolve(process.env.CONCLAVE_HOME);
  return path.join(os.homedir(), '.conclave');
}

export function getConclavePaths(overrideHome?: string): ConclavePaths {
  const home = resolveConclaveHome(overrideHome);
  const radarDir = path.join(home, 'radar');
  return {
    home,
    radarDir,
    radarRawDir: path.join(radarDir, 'raw'),
    radarSnapshotsDir: path.join(radarDir, 'snapshots'),
    radarLatestPath: path.join(radarDir, 'latest.json'),
    radarHistoryPath: path.join(radarDir, 'history.jsonl'),
    radarHealthPath: path.join(radarDir, 'health.json'),
    runsDir: path.join(home, 'runs'),
    catalogPath: path.join(home, 'catalog.json'),
    preferencesPath: path.join(home, 'preferences.json'),
    usagePath: path.join(home, 'usage.json'),
    auditPath: path.join(home, 'audit.jsonl'),
    versionPath: path.join(home, 'version.json'),
  };
}

export function ensureDir(dirPath: string): void {
  fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 });
}

export function writeFileAtomic(targetPath: string, data: string | Buffer): void {
  const dir = path.dirname(targetPath);
  ensureDir(dir);
  const tmpPath = path.join(
    dir,
    `.${path.basename(targetPath)}.tmp.${process.pid}.${crypto.randomBytes(6).toString('hex')}`,
  );
  try {
    fs.writeFileSync(tmpPath, data, { mode: 0o600 });
    fs.renameSync(tmpPath, targetPath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // best effort cleanup
    }
    throw err;
  }
}

export function writeJsonAtomic(targetPath: string, value: unknown): void {
  writeFileAtomic(targetPath, JSON.stringify(value, null, 2) + '\n');
}

export function appendJsonLine(targetPath: string, value: unknown): void {
  ensureDir(path.dirname(targetPath));
  fs.appendFileSync(targetPath, JSON.stringify(value) + '\n', { mode: 0o600 });
}

export function readJsonIfExists<T>(targetPath: string): T | null {
  if (!fs.existsSync(targetPath)) return null;
  const raw = fs.readFileSync(targetPath, 'utf8');
  return JSON.parse(raw) as T;
}

export function readJsonLines<T>(targetPath: string): T[] {
  if (!fs.existsSync(targetPath)) return [];
  const raw = fs.readFileSync(targetPath, 'utf8');
  const results: T[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      results.push(JSON.parse(trimmed) as T);
    } catch {
      // skip truncated trailing line on crash recovery
    }
  }
  return results;
}

export function sha256Hex(data: string | Buffer): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

export function sanitizeRelativePath(relPath: string): string {
  const normalized = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!normalized || normalized.includes('\0')) {
    throw new Error(`Invalid relative path: ${relPath}`);
  }
  const parts = normalized.split('/');
  for (const part of parts) {
    if (!part || part === '.' || part === '..') {
      throw new Error(`Path traversal rejected: ${relPath}`);
    }
  }
  return parts.join('/');
}

export function assertPathInside(rootDir: string, candidatePath: string): string {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedCandidate = path.resolve(rootDir, candidatePath);
  if (
    resolvedCandidate !== resolvedRoot &&
    !resolvedCandidate.startsWith(resolvedRoot + path.sep)
  ) {
    throw new Error(`Path escapes authorized root: ${candidatePath}`);
  }
  return resolvedCandidate;
}

/** Read a regular file that really lies inside `root`, whatever links a model may have left. Null if it does not. */
export function readInside(root: string, rel: string, maxBytes = 8 * 1024 * 1024): Buffer | null {
  try {
    const full = fs.realpathSync(assertPathInside(root, rel));
    assertPathInside(fs.realpathSync(root), full);
    const fd = fs.openSync(full, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    try {
      const st = fs.fstatSync(fd);
      return st.isFile() && st.size <= maxBytes ? fs.readFileSync(fd) : null;
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return null;
  }
}

/** Write a file inside `root`, replacing links instead of following them. */
export function writeInside(root: string, rel: string, data: Buffer | string): void {
  const base = fs.realpathSync(root);
  let dir = base;
  for (const part of path.dirname(sanitizeRelativePath(rel)).split('/')) {
    if (part === '.') continue;
    dir = path.join(dir, part);
    const st = fs.lstatSync(dir, { throwIfNoEntry: false });
    if (st && !st.isDirectory()) fs.rmSync(dir, { force: true });
    if (!st?.isDirectory()) fs.mkdirSync(dir);
  }
  const target = path.join(dir, path.basename(rel));
  fs.rmSync(target, { recursive: true, force: true });
  fs.writeFileSync(target, data, { flag: 'wx' });
}

export async function withFileLock<T>(
  lockPath: string,
  fn: () => Promise<T>,
  options: { timeoutMs?: number; staleMs?: number } = {},
): Promise<T> {
  const timeoutMs = options.timeoutMs ?? 15_000;
  const staleMs = options.staleMs ?? 120_000;
  ensureDir(path.dirname(lockPath));
  const deadline = Date.now() + timeoutMs;

  while (true) {
    try {
      const fd = fs.openSync(lockPath, 'wx', 0o600);
      try {
        fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));
      } finally {
        fs.closeSync(fd);
      }
      break;
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code !== 'EEXIST') throw err;
      try {
        const st = fs.statSync(lockPath);
        if (Date.now() - st.mtimeMs > staleMs) {
          fs.unlinkSync(lockPath);
          continue;
        }
      } catch {
        continue;
      }
      if (Date.now() >= deadline) {
        throw new Error(`Timed out acquiring lock: ${lockPath}`);
      }
      await new Promise((r) => setTimeout(r, 40 + Math.floor(Math.random() * 40)));
    }
  }

  try {
    return await fn();
  } finally {
    try {
      fs.unlinkSync(lockPath);
    } catch {
      // ignore if already removed
    }
  }
}

export function pruneDirectoryOldest(dirPath: string, maxFiles: number): void {
  if (!fs.existsSync(dirPath)) return;
  const entries = fs
    .readdirSync(dirPath)
    .map((name) => {
      const full = path.join(dirPath, name);
      try {
        const st = fs.statSync(full);
        return st.isFile() ? { full, mtimeMs: st.mtimeMs } : null;
      } catch {
        return null;
      }
    })
    .filter((x): x is { full: string; mtimeMs: number } => x !== null)
    .sort((a, b) => b.mtimeMs - a.mtimeMs);

  for (const stale of entries.slice(maxFiles)) {
    try {
      fs.unlinkSync(stale.full);
    } catch {
      // ignore
    }
  }
}
