import { schedule } from './solution.mjs';
import { check, cpuMs, done, eq, rng, same } from './check.mjs';
const I = (id, start, end, weight) => ({ id, start, end, weight });
eq('empty', () => schedule([]), { total: 0, ids: [] });
eq('touching', () => schedule([I('a', 0, 1, 1), I('b', 1, 2, 1)]), { total: 2, ids: ['a', 'b'] });
eq('invalid ones', () => schedule([I('a', 2, 1, 9), I('b', 0, NaN, 9), I('c', 0, 1, 0), I('d', 0, Infinity, 5), I('e', 0, 1, 2)]), { total: 2, ids: ['e'] });
eq('fewer wins', () => schedule([I('a', 0, 1, 1), I('b', 1, 2, 1), I('z', 0, 2, 2)]), { total: 2, ids: ['z'] });
eq('smaller ids win', () => schedule([I('b', 0, 2, 3), I('a', 1, 3, 3)]), { total: 3, ids: ['a'] });
eq('ids sorted as strings', () => schedule([I('10', 0, 1, 1), I('9', 1, 2, 1), I('B', 2, 3, 1), I('a', 3, 4, 1)]).ids, ['10', '9', 'B', 'a']);
eq('points inside nothing', () => schedule([I('a', 1, 1, 1), I('b', 1, 1, 1), I('c', 0, 2, 1)]), { total: 2, ids: ['a', 'b'] });
const cmp = (a, b) => { for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1; return 0; };
function brute(v) {
  let best = { total: 0, ids: [] };
  for (let m = 1; m < 1 << v.length; m++) {
    const s = v.filter((_, i) => m & (1 << i));
    if (!s.every((a, i) => s.every((b, j) => i >= j || a.end <= b.start || b.end <= a.start))) continue;
    const c = { total: s.reduce((x, y) => x + y.weight, 0), ids: s.map((x) => x.id).sort() };
    if (c.total > best.total || (c.total === best.total && (c.ids.length < best.ids.length || (c.ids.length === best.ids.length && cmp(c.ids, best.ids) < 0)))) best = c;
  }
  return best;
}
for (let r = 0; r < 6; r++) check(`random ${r}`, () => {
  const n = rng(r + 1);
  for (let k = 0; k < 60; k++) {
    const v = Array.from({ length: 2 + n(7) }, (_, i) => { const s = n(8); return I('abcdefghij'[i], s, s + n(4), 1 + n(3)); });
    if (!same(schedule(v), brute(v))) return false;
  }
  return true;
});
check('fast on 20,000', () => { const n = rng(7), v = Array.from({ length: 20000 }, (_, i) => { const s = n(1e6); return I(`i${i}`, s, s + 1 + n(500), 1 + n(1000)); }); return cpuMs(() => schedule(v)) < 4000; });
check('input unchanged', () => { const v = [I('b', 5, 6, 1), I('a', 0, 1, 1)], c = JSON.stringify(v); schedule(v); return JSON.stringify(v) === c; });
done();
