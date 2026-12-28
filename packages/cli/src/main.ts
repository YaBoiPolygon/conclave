import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import {
  appPaths,
  doctor,
  doctorText,
  ensureDir,
  findBrowser,
  install,
  listRuns,
  loadRun,
  MIN_NODE,
  nodeIsNewEnough,
  refreshRadar,
  runDir,
  runReport,
  uninstall,
  VERSION,
  writeFileAtomic,
  type Step,
} from '@conclave/core';
import { serveStdio } from '@conclave/mcp';

const HELP = `conclave ${VERSION}: a council of the models in your own T3 Code accounts

You use it in a T3 Code chat: /conclave build me a tip calculator page

Setup and upkeep (this command):
  conclave install             Set it up for this user, or update it
  conclave uninstall           Undo that. --purge also deletes past runs and preferences
  conclave doctor              Check the setup and explain fixes
  conclave browser install     Download Chromium for page checks, if you have no Chrome
  conclave radar refresh       Fetch the public benchmark data now
  conclave runs                List past runs
  conclave report <run id>     Write one run as an HTML page
  conclave mcp                 The server that T3 Code starts by itself
`;

const require = createRequire(import.meta.url);
const packageDir = (name: string) => path.dirname(require.resolve(`${name}/package.json`));

const tilde = (p: string) => (process.env.HOME && p.startsWith(process.env.HOME) ? `~${p.slice(process.env.HOME.length)}` : p);
function printSteps(steps: Step[]): void {
  const mark = { added: '+', updated: '~', unchanged: '=', removed: '-', failed: '!' };
  for (const s of steps) console.log(`  ${mark[s.status]} ${s.what}: ${s.status}  ${tilde(s.path)}${s.detail ? `\n      ${s.detail}` : ''}`);
}

async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { help: { type: 'boolean', short: 'h' }, version: { type: 'boolean', short: 'v' }, purge: { type: 'boolean' }, force: { type: 'boolean' } } });
  const [command, sub] = positionals;
  if (values.version) return console.log(VERSION), 0;
  if (values.help || !command) return console.log(HELP), 0;
  const [major, minor] = process.versions.node.split('.').map(Number) as [number, number];
  if (!nodeIsNewEnough([major, minor])) {
    console.error(`Conclave needs Node.js ${MIN_NODE.join('.')} or newer. This is ${process.versions.node}.`);
    return 1;
  }

  switch (command) {
    case 'mcp':
      await serveStdio();
      return new Promise(() => undefined);
    case 'install': {
      const report = await install({ sourceDir: path.dirname(fileURLToPath(import.meta.url)), resolveDependency: packageDir });
      console.log(`Conclave ${VERSION}\n`);
      printSteps(report.steps);
      for (const w of report.warnings) console.log(`  * ${w}`);
      console.log('\nChecking the setup…\n');
      const findings = await doctor();
      console.log(doctorText(findings));
      if (!report.ok || findings.some((f) => f.status === 'fail')) return 1;
      console.log(`\nNext: open a T3 Code chat and type\n\n  /conclave build me a tip calculator page\n\nIn a chat that was already open, first run "Restart agent session" from the command palette.`);
      return 0;
    }
    case 'uninstall': {
      const { steps, kept } = uninstall({ purge: values.purge });
      printSteps(steps);
      console.log(steps.length === 0 ? 'Nothing was installed.' : `\nConclave is removed.${kept ? ` Your runs and preferences are still in ${tilde(kept)}. Delete that folder, or use --purge, to remove them too.` : ''}`);
      return steps.some((s) => s.status === 'failed') ? 1 : 0;
    }
    case 'doctor': {
      const findings = await doctor();
      console.log(doctorText(findings));
      return findings.some((f) => f.status === 'fail') ? 1 : 0;
    }
    case 'browser': {
      if (sub !== 'install') return console.error('Usage: conclave browser install'), 1;
      const have = await findBrowser();
      if (have && !values.force) return console.log(`There is already a browser: ${have.path} (${have.from}). Use --force to download one anyway.`), 0;
      const { spawn } = await import('node:child_process');
      return new Promise((resolve) => spawn(process.execPath, [path.join(packageDir('playwright-core'), 'cli.js'), 'install', 'chromium'], { stdio: 'inherit' }).on('exit', (code) => resolve(code ?? 1)));
    }
    case 'radar': {
      const { snapshot, warnings } = await refreshRadar({ force: sub === 'refresh' });
      const ok = snapshot.sources.filter((s) => s.status === 'ok' || s.status === 'not_modified');
      console.log(`${ok.length} sources, ${snapshot.createdAt}`);
      for (const w of warnings) console.log(`  * ${w}`);
      return ok.length > 0 ? 0 : 1;
    }
    case 'runs': {
      const runs = listRuns().slice(0, 30);
      if (runs.length === 0) console.log('No runs yet.');
      for (const r of runs) console.log(`${r.id}  ${r.status.padEnd(9)}  ${(r.final?.trust ?? '').padEnd(10)}  ${String(r.attempts.length).padStart(2)} tasks  ${r.prompt.replace(/\s+/g, ' ').slice(0, 60)}`);
      return 0;
    }
    case 'report': {
      if (!sub) return console.error('Usage: conclave report <run id>   ("conclave runs" lists them)'), 1;
      const file = path.join(runDir(undefined, sub), 'report.html');
      writeFileAtomic(file, runReport(loadRun(undefined, sub)));
      console.log(file);
      return 0;
    }
    default:
      console.error(`Unknown command "${command}".\n\n${HELP}`);
      return 1;
  }
}

ensureDir(appPaths().home);
main(process.argv.slice(2)).then(
  (code) => (process.exitCode = code),
  (err: unknown) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  },
);
