export function diff(a, b) {
  const n = a.length, m = b.length, V = new Map([[1, 0]]), trace = []; let D = 0;
  outer: for (; ; D++) {
    trace.push(new Map(V));
    for (let k = -D; k <= D; k += 2) {
      let x = k === -D || (k !== D && (V.get(k - 1) ?? -1) < (V.get(k + 1) ?? -1)) ? V.get(k + 1) ?? 0 : (V.get(k - 1) ?? 0) + 1, y = x - k;
      while (x < n && y < m && a[x] === b[y]) { x++; y++; }
      V.set(k, x); if (x >= n && y >= m) break outer;
    }
  }
  const out = []; let x = n, y = m;
  for (let d = D; d >= 0; d--) {
    const P = trace[d], k = x - y;
    const pk = k === -d || (k !== d && (P.get(k - 1) ?? -1) < (P.get(k + 1) ?? -1)) ? k + 1 : k - 1;
    const px = d === 0 ? 0 : P.get(pk) ?? 0, py = d === 0 ? 0 : px - pk;
    while (x > px && y > py) { out.push([' ', a[--x]]); y--; }
    if (d > 0) { if (x === px) out.push(['+', b[--y]]); else out.push(['-', a[--x]]); }
  }
  out.reverse(); const res = []; let del = [], ins = [];
  const flush = () => { res.push(...del, ...ins); del = []; ins = []; };
  for (const e of out) { if (e[0] === '-') del.push(e); else if (e[0] === '+') ins.push(e); else { flush(); res.push(e); } }
  flush(); return res;
}
export function unified(a, b, context = 3) {
  const s = diff(a, b), ch = s.flatMap((e, i) => (e[0] === ' ' ? [] : [i])); if (!ch.length) return [];
  const groups = []; for (const i of ch) { const g = groups.at(-1); if (g && i - g[1] - 1 <= 2 * context) g[1] = i; else groups.push([i, i]); }
  const out = [];
  for (const [f, l] of groups) {
    const from = Math.max(0, f - context), to = Math.min(s.length - 1, l + context), part = s.slice(from, to + 1), before = s.slice(0, from);
    const c = (list, op) => list.filter((e) => e[0] !== op).length;
    const h = (skip) => { const n = c(part, skip), p = c(before, skip); return n === 1 ? `${p + 1}` : `${n === 0 ? p : p + 1},${n}`; };
    out.push(`@@ -${h('+')} +${h('-')} @@`, ...part.map(([o, t]) => o + t));
  }
  return out;
}
