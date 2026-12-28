const J = [['A3', 'B2', 'C4'], ['B4', 'A1', 'C3'], ['C2', 'B3', 'A5'], ['A2', 'C5', 'B1']].map((j) => j.map((o) => [o[0], +o[1]]));
export default () => {
  let best = Infinity;
  // Every active schedule is reached by dispatching operations in some order, each as early as it fits after the last one on its machine.
  const seen = new Set();
  const go = (pc, ready, free, end) => {
    if (end >= best) return;
    if (pc.every((p) => p === 3)) { best = end; return; }
    const k = [pc, ready, free.A, free.B, free.C, end].join(); if (seen.has(k)) return; seen.add(k);
    for (let i = 0; i < 4; i++) {
      if (pc[i] === 3) continue; const [m, d] = J[i][pc[i]]; let s = Math.max(ready[i], free[m]); if (m === 'B' && s < 6 && s + d > 5) s = 6;
      go(pc.map((p, j) => (j === i ? p + 1 : p)), ready.map((r, j) => (j === i ? s + d : r)), { ...free, [m]: s + d }, Math.max(end, s + d));
    }
  };
  go([0, 0, 0, 0], [0, 0, 0, 0], { A: 0, B: 0, C: 0 }, 0); return String(best);
};
