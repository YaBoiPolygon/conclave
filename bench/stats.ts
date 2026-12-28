/** Wilson score interval for a pass rate, 95 %. */
export function wilson(passed: number, n: number): [number, number] {
  if (n === 0) return [0, 1];
  const z = 1.96, p = passed / n, d = 1 + (z * z) / n;
  const mid = (p + (z * z) / (2 * n)) / d, half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
  return [Math.max(0, mid - half), Math.min(1, mid + half)];
}

/** Paired bootstrap interval of the mean difference, 95 %, with a fixed seed so that a report can be rebuilt. */
export function bootstrap(differences: number[], rounds = 10_000): [number, number] {
  const n = differences.length;
  if (n === 0) return [0, 0];
  let s = 20261228;
  const next = () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 2 ** 32; };
  const means = Array.from({ length: rounds }, () => { let sum = 0; for (let i = 0; i < n; i++) sum += differences[Math.floor(next() * n)]!; return sum / n; }).sort((a, b) => a - b);
  return [means[Math.floor(rounds * 0.025)]!, means[Math.floor(rounds * 0.975)]!];
}
