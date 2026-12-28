const less = (a, b) => { for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] < b[i]; return false; };
export function schedule(list) {
  const v = list.filter((x) => [x.start, x.end, x.weight].every(Number.isFinite) && x.end >= x.start && x.weight > 0)
    .sort((a, b) => a.end - b.end || a.start - b.start || (a.id < b.id ? -1 : 1));
  // best[i]: best over the first i, as a linked list so ties are only expanded when needed
  const best = [{ t: 0, n: 0, id: null, prev: null }];
  const ids = (x) => { const o = []; for (; x.id !== null; x = x.prev) o.push(x.id); return o.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)); };
  for (let i = 0; i < v.length; i++) {
    let lo = 0, hi = i;
    while (lo < hi) { const m = (lo + hi) >> 1; if (v[m].end <= v[i].start) lo = m + 1; else hi = m; }
    const p = best[lo], a = { t: p.t + v[i].weight, n: p.n + 1, id: v[i].id, prev: p }, b = best[i];
    best.push(a.t !== b.t ? (a.t > b.t ? a : b) : a.n !== b.n ? (a.n < b.n ? a : b) : less(ids(a), ids(b)) ? a : b);
  }
  return { total: best.at(-1).t, ids: ids(best.at(-1)) };
}
