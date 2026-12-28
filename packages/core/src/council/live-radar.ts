import type { RadarSnapshot } from '../types.js';
import { loadLatestRadarSnapshot, refreshRadar } from '../radar/radar-service.js';

const FRESH_MS = 3 * 86_400_000;
let refreshing: Promise<unknown> | null = null;

/**
 * Real benchmark data for a live run, or null. A missing snapshot is worth a
 * short wait; a stale one is used while a new one loads. Synthetic test data
 * never gets through.
 */
export async function liveRadar(home?: string, waitMs = 25_000): Promise<RadarSnapshot | null> {
  const read = () => {
    try {
      const s = loadLatestRadarSnapshot(home);
      return s && !s.synthetic ? s : null;
    } catch {
      return null;
    }
  };
  const have = read();
  const old = !have || Date.now() - Date.parse(have.createdAt) > FRESH_MS;
  if (old && process.env.CONCLAVE_OFFLINE_ONLY !== '1') {
    // One attempt per process: a source outage must not slow every stage down.
    refreshing ??= refreshRadar({ homeDir: home }).catch(() => null);
    if (!have) {
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([refreshing, new Promise((r) => (timer = setTimeout(r, waitMs)))]);
      clearTimeout(timer);
    }
  }
  return have ?? read();
}
