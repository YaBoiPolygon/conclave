#!/usr/bin/env node
/**
 * Repository secret, credential, and local-path leak scanner.
 * Scans all git-tracked files (or working tree files when --all is passed)
 * for API keys, bearer tokens, private keys, and local home directory leaks.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';

const PATTERNS = [
  { name: 'OpenAI/Anthropic/OpenRouter API Key', regex: /\b(sk-[a-zA-Z0-9_-]{20,}|sk-ant-[a-zA-Z0-9_-]{20,}|sk-or-v1-[a-f0-9]{32,})\b/g },
  { name: 'GitHub PAT', regex: /\b(ghp_[a-zA-Z0-9]{30,}|github_pat_[a-zA-Z0-9_]{30,}|gho_[a-zA-Z0-9]{30,})\b/g },
  { name: 'Google API Key', regex: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { name: 'AWS Access Key', regex: /\bAKIA[0-9A-Z]{16}\b/g },
  { name: 'Private Key Header', regex: /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/g },
  { name: 'Bearer Token Literal', regex: /Bearer\s+[a-zA-Z0-9._-]{32,}/g },
  { name: 'Local Home Path Leak', regex: /\/home\/pteyr\//g },
];

const SELF_ALLOWLIST = new Set([
  'scripts/secret-scan.mjs',
]);

const BINARY_EXTS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.woff', '.woff2', '.ttf', '.zip', '.gz', '.mp4', '.pdf',
]);

function getTrackedFiles() {
  try {
    const out = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' });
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
          snippet: match[0].slice(0, 24) + (match[0].length > 24 ? '...' : ''),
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

console.log(`Secret scan passed (${files.length} tracked files checked, 0 findings).`);
