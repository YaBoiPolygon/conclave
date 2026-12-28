/**
 * Quota pools: what actually runs out.
 *
 * This table is a hint, never a requirement. A driver that is missing here gets
 * one pool per account with unknown windows, and everything still works: limits
 * are learned from real limit messages. Sources and dates: docs/quotas.md.
 */
export interface PoolProfile {
  driver: string;
  pools: Array<{
    key: string;
    label: string;
    /** Labs metered in this pool. `null` catches everything not claimed above. */
    labs: string[] | null;
    /** Matches this pool's windows in `t3 usage limits` output, by id or label. */
    measured?: RegExp;
  }>;
  windows: Array<{ id: 'short' | 'long'; label: string; minutes: number }>;
}

const ROLLING_WINDOWS: PoolProfile['windows'] = [
  { id: 'short', label: '5-hour', minutes: 300 },
  { id: 'long', label: 'weekly', minutes: 10_080 },
];

export const POOL_PROFILES: PoolProfile[] = [
  { driver: 'claudeAgent', pools: [{ key: 'main', label: 'plan', labs: null }], windows: ROLLING_WINDOWS },
  { driver: 'codex', pools: [{ key: 'main', label: 'plan', labs: null }], windows: ROLLING_WINDOWS },
  {
    driver: 'antigravity',
    pools: [
      { key: 'gemini', label: 'Gemini pool', labs: ['Google DeepMind'], measured: /^(gemini\b|session$|weekly$)/i },
      { key: 'partner', label: 'partner-model pool', labs: null, measured: /^(3p-|claude|gpt)/i },
    ],
    windows: ROLLING_WINDOWS,
  },
];

const DEFAULT_PROFILE: PoolProfile = {
  driver: '*',
  pools: [{ key: 'main', label: 'plan', labs: null }],
  windows: ROLLING_WINDOWS,
};

export function profileFor(driver: string): PoolProfile {
  return POOL_PROFILES.find((p) => p.driver === driver) ?? DEFAULT_PROFILE;
}

export function poolKeyFor(driver: string, lab: string): string {
  const profile = profileFor(driver);
  return (profile.pools.find((p) => p.labs?.includes(lab)) ?? profile.pools.find((p) => p.labs === null) ?? profile.pools[0]!).key;
}

export function poolLabel(driver: string, poolKey: string): string {
  return profileFor(driver).pools.find((p) => p.key === poolKey)?.label ?? 'plan';
}

export function hasSeparatePools(driver: string): boolean {
  return profileFor(driver).pools.length > 1;
}
