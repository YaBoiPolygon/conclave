/** Tiny test harness. Prints one JSON line; the grader reads the last line. */
const results = [];
export const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
export function check(name, fn) {
  try {
    results.push([name, fn() === true]);
  } catch {
    results.push([name, false]);
  }
}
export const eq = (name, get, want) => check(name, () => same(get(), want));
export const throws = (name, fn) => {
  let threw = false;
  try { fn(); } catch { threw = true; }
  results.push([name, threw]);
};
/** Seeded, so every arm meets the same cases. */
export function rng(seed) {
  let s = seed >>> 0;
  return (n) => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return Math.floor((s / 2 ** 32) * n); };
}
export const done = () => console.log(JSON.stringify({ passed: results.filter((r) => r[1]).length, total: results.length, failed: results.filter((r) => !r[1]).map((r) => r[0]) }));
/** CPU time, so a busy computer does not fail a fast solution. */
export function cpuMs(fn) {
  const before = process.cpuUsage();
  fn();
  const used = process.cpuUsage(before);
  return (used.user + used.system) / 1000;
}
