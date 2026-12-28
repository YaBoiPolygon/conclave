const memo = new Map();
const go = (x, th) => {
  if (th.every((s) => s[0] === 6)) return x === 2 ? 1n : 0n;
  const k = x + '|' + th.join('|'); if (memo.has(k)) return memo.get(k);
  let n = 0n;
  for (let i = 0; i < 3; i++) { const [pc, t] = th[i]; if (pc === 6) continue; const nx = pc % 3 === 2 ? t : x, nt = pc % 3 === 0 ? x : pc % 3 === 1 ? t + 1 : 0; n += go(nx, th.map((s, j) => (j === i ? [pc + 1, nt] : s))); }
  memo.set(k, n); return n;
};
export default () => String(go(0, [[0, 0], [0, 0], [0, 0]]));
