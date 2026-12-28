const M = ['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'], D = ['sun','mon','tue','wed','thu','fri','sat'];
const F = [[0, 59], [0, 23], [1, 31], [1, 12, M, 1], [0, 7, D, 0]];
function field(text, [lo, hi, names, base]) {
  const num = (s) => {
    const k = names ? names.indexOf(s.toLowerCase()) : -1;
    if (k >= 0) return k + base;
    if (!/^\d+$/.test(s) || +s < lo || +s > hi) throw new Error(`bad value ${s}`);
    return +s;
  };
  const out = new Set();
  for (const item of text.split(',')) {
    const m = item.match(/^(\*|[^-/*]+)(?:-([^-/*]+))?(?:\/(\d+))?$/);
    if (!m || (m[1] === '*' && m[2])) throw new Error(`bad item ${item}`);
    const step = m[3] === undefined ? 1 : +m[3];
    if (step < 1) throw new Error('bad step');
    const a = m[1] === '*' ? lo : num(m[1]);
    const b = m[1] === '*' ? hi : m[2] ? num(m[2]) : m[3] !== undefined ? hi : a;
    if (b < a) throw new Error('inverted range');
    for (let i = a; i <= b; i += step) out.add(i);
  }
  return out;
}
export function next(expression, after) {
  const parts = expression.trim().split(/\s+/);
  if (parts.length !== 5) throw new Error('five fields');
  const [mi, h, dom, mo, dow] = parts.map((p, i) => field(p, F[i]));
  if (dow.has(7)) dow.add(0);
  const either = !parts[2].startsWith('*') && !parts[4].startsWith('*');
  const end = after.getTime() + 8 * 366 * 864e5;
  const t = new Date(Math.floor(after.getTime() / 6e4) * 6e4 + 6e4);
  while (t.getTime() <= end) {
    const a = dom.has(t.getUTCDate()), b = dow.has(t.getUTCDay());
    if (!mo.has(t.getUTCMonth() + 1) || !(either ? a || b : a && b)) t.setUTCHours(24, 0, 0, 0);
    else if (!h.has(t.getUTCHours())) t.setUTCHours(t.getUTCHours() + 1, 0, 0, 0);
    else if (!mi.has(t.getUTCMinutes())) t.setUTCMinutes(t.getUTCMinutes() + 1);
    else return t;
  }
  return null;
}
