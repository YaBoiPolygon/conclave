const N = '(?:0|[1-9]\\d*)', ID = '(?:0|[1-9]\\d*|\\d*[a-zA-Z-][0-9a-zA-Z-]*)';
const PRE = `(?:-(${ID}(?:\\.${ID})*))?(?:\\+[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*)?`;
const FULL = new RegExp(`^(${N})\\.(${N})\\.(${N})${PRE}$`);
const X = `(?:${N}|[xX*])`;
const PART = new RegExp(`^(${X})(?:\\.(${X})(?:\\.(${X})${PRE})?)?$`);
const parse = (s) => { const m = FULL.exec(s); return m && { v: [+m[1], +m[2], +m[3]], pre: m[4] ? m[4].split('.') : [] }; };
function cmp(a, b) {
  for (let i = 0; i < 3; i++) if (a.v[i] !== b.v[i]) return a.v[i] - b.v[i];
  if (!a.pre.length || !b.pre.length) return b.pre.length - a.pre.length;
  for (let i = 0; ; i++) {
    const x = a.pre[i], y = b.pre[i];
    if (x === undefined || y === undefined) return x === y ? 0 : x === undefined ? -1 : 1;
    if (x === y) continue;
    const p = /^\d+$/.test(x), q = /^\d+$/.test(y);
    if (p && q) return +x - +y;
    if (p !== q) return p ? -1 : 1;
    return x < y ? -1 : 1;
  }
}
const at = (v, pre = []) => ({ v, pre });
const under = (v) => ['<', at(v, ['0'])];
function partial(s) {
  const m = PART.exec(s); if (!m) throw new Error(`bad range ${s}`);
  const p = [m[1], m[2], m[3]].map((x) => (x === undefined || /[xX*]/.test(x) ? null : +x));
  const n = p.findIndex((x) => x === null), k = n < 0 ? 3 : n;
  return { k, v: p.map((x, i) => (i < k ? x : 0)), pre: k === 3 && m[4] ? m[4].split('.') : [] };
}
const bump = (v, i) => v.map((x, j) => (j < i ? x : j === i ? x + 1 : 0));
function expand(op, s) {
  const p = partial(s), low = at(p.v, p.pre);
  if (op === '~') return p.k === 0 ? [] : [['>=', low], under(bump(p.v, p.k === 1 ? 0 : 1))];
  if (op === '^') { if (p.k === 0) return []; const nz = p.v.findIndex((x) => x > 0); return [['>=', low], under(bump(p.v, nz < 0 || nz >= p.k ? p.k - 1 : nz))]; }
  if (p.k === 3) return [[op || '=', low]];
  if (p.k === 0) return op === '>' || op === '<' ? [['<', at([0, 0, 0], ['0'])]] : [];
  if (op === '>') return [['>=', at(bump(p.v, p.k - 1))]];
  if (op === '>=') return [['>=', low]];
  if (op === '<') return [under(p.v)];
  if (op === '<=') return [under(bump(p.v, p.k - 1))];
  return [['>=', low], under(bump(p.v, p.k - 1))];
}
function set(text) {
  const t = text.trim(); if (!t) return [];
  const h = t.match(/^(\S+)\s+-\s+(\S+)$/);
  if (h) return [...expand('>=', h[1]), ...expand('<=', h[2])];
  const out = [];
  const flat = t.replace(/(>=|<=|>|<|=|~|\^)\s+/g, '$1');
  for (const c of flat.split(/\s+/)) { const m = c.match(/^(>=|<=|>|<|=|~|\^)?(.+)$/); if (!m) throw new Error('bad'); out.push(...expand(m[1] ?? '', m[2])); }
  return out;
}
const ok = (v, [op, b]) => { const c = cmp(v, b); return op === '=' ? c === 0 : op === '>' ? c > 0 : op === '>=' ? c >= 0 : op === '<' ? c < 0 : c <= 0; };
export function satisfies(version, range) {
  const sets = range.split('||').map(set); const v = parse(version); if (!v) return false;
  return sets.some((s, i) => s.every((c) => ok(v, c)) && (!v.pre.length || s.some(([, b]) => b.pre.length && !(b.pre.length === 1 && b.pre[0] === '0' && !range.split('||')[i].includes('-0')) && b.v.every((x, j) => x === v.v[j]))));
}
