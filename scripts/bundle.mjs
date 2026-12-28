#!/usr/bin/env node
/** One file for everything but Playwright and axe, which must stay on disk as they are. */
import { build } from 'esbuild';
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const out = 'packages/cli/dist';
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const { metafile } = await build({
  metafile: true,
  entryPoints: ['packages/cli/src/main.ts'],
  outfile: `${out}/conclave.mjs`,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  external: ['playwright-core', 'axe-core'],
  banner: { js: '#!/usr/bin/env node\nimport { createRequire as __createRequire } from "node:module";\nconst __require = __createRequire(import.meta.url);\nconst require = __require;' },
  legalComments: 'none',
  logLevel: 'warning',
});
chmodSync(`${out}/conclave.mjs`, 0o755);
cpSync('skill', `${out}/skill`, { recursive: true });
cpSync('LICENSE', 'packages/cli/LICENSE');
cpSync('README.md', 'packages/cli/README.md');

// Every package compiled into the bundle keeps its licence text.
const roots = new Set();
for (const input of Object.keys(metafile.inputs)) {
  const match = input.match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//);
  if (match) roots.add(match[1]);
}
const notices = [...roots].sort().map((root) => {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const file = readdirSync(root).find((f) => /^licen[cs]e/i.test(f));
  return `${pkg.name} ${pkg.version} (${pkg.license ?? 'see text'})\n\n${file ? readFileSync(join(root, file), 'utf8').trim() : 'No licence file in the package.'}`;
});
if (existsSync('THIRD_PARTY_NOTICES.md')) notices.unshift(readFileSync('THIRD_PARTY_NOTICES.md', 'utf8').trim());
writeFileSync(`${out}/THIRD_PARTY.txt`, `${notices.join(`\n\n${'-'.repeat(72)}\n\n`)}\n`);
