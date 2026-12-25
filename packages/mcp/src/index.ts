import { CONCLAVE_VERSION } from '@conclave/core';

export function getMcpServerInfo(): { name: string; version: string } {
  return { name: 'conclave', version: CONCLAVE_VERSION };
}
