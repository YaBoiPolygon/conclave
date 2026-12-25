#!/usr/bin/env node
import { runCli } from './cli.js';

runCli(process.argv.slice(2))
  .then((code) => {
    if (code !== 0) process.exit(code);
  })
  .catch((err) => {
    process.stderr.write(`conclave error: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  });
