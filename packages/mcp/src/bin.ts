#!/usr/bin/env node
import { getMcpServerInfo } from './index.js';

if (process.argv.includes('--version')) {
  console.log(getMcpServerInfo().version);
}
