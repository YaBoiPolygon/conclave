const g = (a, b) => (b ? g(b, a % b) : a);
const add = (a, b) => { const n = a[0] * b[1] + b[0] * a[1], d = a[1] * b[1], k = g(n, d); return [n / k, d / k]; };
const times = (a, n, d) => { const x = a[0] * BigInt(n), y = a[1] * BigInt(d), k = g(x, y); return [x / k, y / k]; };
const E = (r, b, sb, sw) => {
  if (sb === 3 || sw === 3) return [0n, 1n];
  const all = r + b + 3; let e = [1n, 1n];
  if (r) e = add(e, times(E(r - 1, b + 1, sb, sw), r, all));
  if (b) e = add(e, times(E(r, b - 1, sb + 1, sw), b, all));
  return add(e, times(E(r, b, sb, sw + 1), 3, all));
};
export default () => E(5, 4, 0, 0).join('/');
