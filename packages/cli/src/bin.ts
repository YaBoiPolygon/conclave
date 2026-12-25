#!/usr/bin/env node
import { getCliVersion } from './index.js';

console.log(`conclave v${getCliVersion()}`);
