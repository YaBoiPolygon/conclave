#!/usr/bin/env node
/** One file for everything but Playwright and axe, which must stay on disk as they are. */
import { build } from 'esbuild';
import { chmodSync, cpSync, mkdirSync, rmSync } from 'node:fs';

const out = 'packages/cli/dist';
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
await build({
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
