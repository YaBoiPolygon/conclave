import { CONCLAVE_VERSION } from '@conclave/core';

export { runCli, type CliIo } from './cli.js';
export {
  isValidLocalHostHeader,
  isValidLocalOriginHeader,
  startConclaveServer,
  type ConclaveServerOptions,
  type RunningConclaveServer,
} from './server.js';

export function getCliVersion(): string {
  return CONCLAVE_VERSION;
}
