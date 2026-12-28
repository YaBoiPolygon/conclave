#!/usr/bin/env node
/**
 * Fails on credentials, home paths and personal account details in tracked or new files.
 * Account names come from this machine's own T3 Code and Conclave data at scan
 * time, so every contributor is protected and no name is written down here.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PATTERNS = [
  { name: 'OpenAI/Anthropic/OpenRouter API Key', regex: /\b(sk-[a-zA-Z0-9_-]{20,}|sk-ant-[a-zA-Z0-9_-]{20,}|sk-or-v1-[a-f0-9]{32,})\b/g },
  { name: 'GitHub PAT', regex: /\b(ghp_[a-zA-Z0-9]{30,}|github_pat_[a-zA-Z0-9_]{30,}|gho_[a-zA-Z0-9]{30,})\b/g },
  { name: 'Google API Key', regex: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { name: 'AWS Access Key', regex: /\bAKIA[0-9A-Z]{16}\b/g },
  { name: 'Private Key Header', regex: /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/g },
  { name: 'Bearer Token Literal', regex: /Bearer\s+[a-zA-Z0-9._-]{32,}/g },
  { name: 'Home path', regex: /(?:\/home\/|\/Users\/|C:\\Users\\)(?!you\b|user\b|me\b|name\b|runner\b|example\b|someone\b)[A-Za-z0-9._-]+/g },
  { name: 'T3 provider instance ID', regex: /\b[a-z][A-Za-z]+_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g },
];

function ownNames() {
  const names = new Set();
  const read = (file, pick) => {
    try {
      for (const n of pick(JSON.parse(readFileSync(file, 'utf8')))) if (typeof n === 'string') names.add(n.trim());
    } catch {
      // Not on this machine, such as in CI.
    }
  };
  const home = os.homedir();
  read(path.join(home, '.t3/userdata/settings.json'), (s) => Object.entries(s.providerInstances ?? {}).flatMap(([id, i]) => [id, i?.displayName]));
  read(path.join(home, '.conclave/catalog.json'), (c) => (c.accounts ?? []).flatMap((a) => [a.id, a.nickname]));
  // Plain product names are not personal.
  const generic = /^(?:claude(?:agent)?|codex|chatgpt|antigravity|gemini|grok|cursor|copilot|opencode|kiro|pi|fx|muse|openai|anthropic)$/i;
  return [...names].filter((n) => n.length >= 5 && !generic.test(n));
}
for (const n of ownNames()) PATTERNS.push({ name: 'Your own account name or ID', regex: new RegExp(n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi') });

const SELF_ALLOWLIST = new Set(['scripts/secret-scan.mjs']);

const BINARY_EXTS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.woff', '.woff2', '.ttf', '.zip', '.gz', '.mp4', '.pdf',
]);

function getTrackedFiles() {
  try {
    const out = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { encoding: 'utf8' });
    return out.split('\0').filter(Boolean);
  } catch {
    return [];
  }
}

const files = getTrackedFiles();
const findings = [];

for (const rel of files) {
  if (SELF_ALLOWLIST.has(rel)) continue;
  const ext = path.extname(rel).toLowerCase();
  if (BINARY_EXTS.has(ext)) continue;

  let stat;
  try {
    stat = statSync(rel);
  } catch {
    continue;
  }
  if (!stat.isFile() || stat.size > 5 * 1024 * 1024) continue;

  const content = readFileSync(rel, 'utf8');
  const lines = content.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.includes('secret-scan-ignore')) continue;
    for (const pat of PATTERNS) {
      pat.regex.lastIndex = 0;
      const match = pat.regex.exec(line);
      if (match) {
        findings.push({
          file: rel,
          line: i + 1,
          rule: pat.name,
          snippet: `${match[0].slice(0, 6)}…`,
        });
      }
    }
  }
}

if (findings.length > 0) {
  console.error(`SECRET SCAN FAILED: ${findings.length} finding(s):`);
  for (const f of findings) {
    console.error(`  ${f.file}:${f.line} [${f.rule}] ${f.snippet}`);
  }
  process.exit(1);
}

console.log(`Secret scan passed (${files.length} files checked, 0 findings).`);
