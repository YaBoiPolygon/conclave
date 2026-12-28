import fs from 'node:fs';
import path from 'node:path';
import { spawnBoundedSubprocess } from '../sandbox.js';
import { ensureDir } from '../storage.js';

/**
 * Every maker works in a private copy, never in the user's folder. A project
 * change is captured as a patch against the state the run started from.
 */
export interface Base {
  /** `empty`: a new thing. `git`: a commit in the user's repo. `copy`: a snapshot of a plain folder. */
  kind: 'empty' | 'git' | 'copy';
  repoDir: string | null;
  commit: string | null;
}

export interface Artifact {
  /** Folder with the finished files, safe to read and copy. */
  dir: string;
  files: string[];
  /** For project work: the change itself. */
  patchPath: string | null;
}

const SKIP = new Set(['.git', 'node_modules', '.venv', 'venv', '__pycache__', '.next', '.turbo', '.cache', '.conclave', '.agents', '.gemini']);
const SECRET_FILES = /^(?:\.env(?:\..+)?|.*\.pem|.*\.key|id_(?:rsa|ed25519|ecdsa).*|\.npmrc|\.netrc|credentials(?:\.json)?)$/i;
export const COPY_LIMITS = { files: 4000, bytes: 60 * 1024 * 1024, fileBytes: 8 * 1024 * 1024 };

async function git(cwd: string, args: string[], input?: string, extraEnv: Record<string, string> = {}): Promise<{ code: number; out: string; err: string }> {
  const res = await spawnBoundedSubprocess(
    'git',
    // Never run the project's hooks, filters' prompts or signing.
    ['-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', '-c', 'user.name=conclave', '-c', 'user.email=conclave@localhost', '-c', 'core.autocrlf=false', ...args],
    { cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', ...extraEnv }, stdin: input, timeoutMs: 60_000, maxStdoutBytes: 24 * 1024 * 1024 },
  );
  return { code: res.exitCode ?? 1, out: res.stdout, err: res.stderr };
}

export function copyTree(from: string, to: string, options: { skipSecrets?: boolean } = {}): string[] {
  const files: string[] = [];
  let bytes = 0;
  const walk = (rel: string) => {
    const entries = fs.readdirSync(path.join(from, rel), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (SKIP.has(entry.name)) continue;
      if (options.skipSecrets && SECRET_FILES.test(entry.name)) continue;
      const child = path.join(rel, entry.name);
      if (entry.isDirectory()) walk(child);
      else if (entry.isFile()) {
        const size = fs.statSync(path.join(from, child)).size;
        bytes += size;
        if (size > COPY_LIMITS.fileBytes || bytes > COPY_LIMITS.bytes || files.length >= COPY_LIMITS.files) {
          throw new Error(`Too large to copy safely (at ${child}). Limits: ${COPY_LIMITS.files} files, ${COPY_LIMITS.bytes / 1048576} MB.`);
        }
        const target = path.join(to, child);
        ensureDir(path.dirname(target));
        fs.copyFileSync(path.join(from, child), target);
        files.push(child.split(path.sep).join('/'));
      }
      // Symlinks, sockets and devices are left out on purpose.
    }
  };
  ensureDir(to);
  walk('');
  return files;
}

/** Record the starting state without touching the user's checkout, index or branches. */
export async function captureBase(projectDir: string, runDir: string): Promise<Base> {
  const top = await git(projectDir, ['rev-parse', '--show-toplevel']);
  if (top.code === 0) {
    const head = await git(projectDir, ['rev-parse', 'HEAD']);
    if (head.code === 0) {
      // A throwaway index turns the working state, new files included, into a commit
      // object. The user's index, branches, stash and files stay as they are.
      ensureDir(runDir);
      const root = top.out.trim();
      const env = { GIT_INDEX_FILE: path.join(runDir, 'base.index') };
      await git(root, ['read-tree', 'HEAD'], undefined, env);
      await git(root, ['add', '-u'], undefined, env);
      const untracked = (await git(root, ['ls-files', '-o', '--exclude-standard', '-z'])).out
        .split('\0')
        .filter((f) => f && !f.split('/').some((part) => SKIP.has(part)) && !SECRET_FILES.test(path.basename(f)))
        .filter((f) => {
          const st = fs.lstatSync(path.join(root, f), { throwIfNoEntry: false });
          return st?.isFile() && st.size <= COPY_LIMITS.fileBytes;
        })
        .slice(0, COPY_LIMITS.files);
      if (untracked.length > 0) await git(root, ['update-index', '--add', '-z', '--stdin'], untracked.join('\0') + '\0', env);
      const tree = await git(root, ['write-tree'], undefined, env);
      const commit = tree.code === 0 ? await git(root, ['commit-tree', tree.out.trim(), '-p', head.out.trim(), '-m', 'conclave: uncommitted state']) : tree;
      fs.rmSync(env.GIT_INDEX_FILE, { force: true });
      if (commit.code !== 0) throw new Error(`Could not record the project's current state: ${commit.err.slice(0, 200)}`);
      return { kind: 'git', repoDir: root, commit: commit.out.trim() };
    }
  }
  const snapshot = path.join(runDir, 'base');
  copyTree(projectDir, snapshot, { skipSecrets: true });
  await git(snapshot, ['init', '-q']);
  await git(snapshot, ['add', '-A']);
  await git(snapshot, ['commit', '-q', '--allow-empty', '-m', 'base']);
  const commit = await git(snapshot, ['rev-parse', 'HEAD']);
  return { kind: 'copy', repoDir: snapshot, commit: commit.out.trim() };
}

export async function openWorkspace(base: Base, dir: string, from: Artifact | null): Promise<void> {
  if (fs.existsSync(dir)) await closeWorkspace(base, dir);
  if (base.kind === 'empty') {
    ensureDir(dir);
    if (from) copyTree(from.dir, dir);
    return;
  }
  ensureDir(path.dirname(dir));
  const added = await git(base.repoDir!, ['worktree', 'add', '--detach', '--force', dir, base.commit!]);
  if (added.code !== 0) throw new Error(`Could not prepare a private copy: ${added.err.slice(0, 300)}`);
  if (from?.patchPath && fs.statSync(from.patchPath).size > 0) {
    const applied = await git(dir, ['apply', '--whitespace=nowarn', from.patchPath]);
    if (applied.code !== 0) throw new Error(`Could not carry the earlier work over: ${applied.err.slice(0, 300)}`);
  }
}

export async function closeWorkspace(base: Base, dir: string): Promise<void> {
  if (base.kind !== 'empty' && base.repoDir && fs.existsSync(dir)) await git(base.repoDir, ['worktree', 'remove', '--force', dir]);
  fs.rmSync(dir, { recursive: true, force: true });
}

/** Freeze what a maker left behind, so later stages cannot be affected by later edits. */
export async function captureArtifact(base: Base, workDir: string, outDir: string): Promise<Artifact> {
  const dir = path.join(outDir, 'files');
  fs.rmSync(dir, { recursive: true, force: true });
  ensureDir(outDir);
  if (base.kind === 'empty') return { dir, files: copyTree(workDir, dir), patchPath: null };

  const junk = [...SKIP].filter((s) => s !== '.git').map((s) => `:(exclude,glob)**/${s}/**`);
  await git(workDir, ['add', '-A', '-N', '--', '.', ...junk]);
  const diff = await git(workDir, ['diff', '--binary', '--no-ext-diff', base.commit!, '--', '.', ...junk]);
  const names = await git(workDir, ['diff', '--name-only', '-z', '--no-ext-diff', base.commit!, '--', '.', ...junk]);
  const patchPath = path.join(outDir, 'change.patch');
  fs.writeFileSync(patchPath, diff.out, { mode: 0o600 });
  const files = names.out.split('\0').filter(Boolean);
  ensureDir(dir);
  for (const rel of files) {
    const source = path.join(workDir, rel);
    if (!fs.existsSync(source) || !fs.lstatSync(source).isFile()) continue;
    ensureDir(path.dirname(path.join(dir, rel)));
    fs.copyFileSync(source, path.join(dir, rel));
  }
  return { dir, files, patchPath };
}

export async function applyPatch(projectDir: string, patchPath: string): Promise<{ ok: boolean; detail: string }> {
  const top = await git(projectDir, ['rev-parse', '--show-toplevel']);
  const cwd = top.code === 0 ? top.out.trim() : projectDir;
  const check = await git(cwd, ['apply', '--check', '--whitespace=nowarn', patchPath]);
  if (check.code !== 0) return { ok: false, detail: check.err.trim().slice(0, 300) || 'The patch no longer fits.' };
  const res = await git(cwd, ['apply', '--whitespace=nowarn', patchPath]);
  return { ok: res.code === 0, detail: res.err.trim().slice(0, 300) };
}

/** Put a new deliverable in the project under a name nothing uses yet. */
export function deliverNew(artifact: Artifact, projectDir: string, name: string): string {
  let target = path.join(projectDir, name);
  for (let i = 2; fs.existsSync(target); i++) target = path.join(projectDir, `${name}-${i}`);
  copyTree(artifact.dir, target);
  return target;
}
