import { describe, expect, it } from 'vitest';
import { CONCLAVE_VERSION } from '../src/index.js';

describe('@conclave/core smoke', () => {
  it('exports a semver version string', () => {
    expect(CONCLAVE_VERSION).toMatch(/^\d+\.\d+\.\d+/);
  });
});
