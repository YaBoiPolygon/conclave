const R = '23456789TJQKA', S = 'shdc', NAMES = ['high card', 'pair', 'two pair', 'three of a kind', 'straight', 'flush', 'full house', 'four of a kind', 'straight flush'];
const lex = (a, b) => { for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] - b[i]; return 0; };
const top = (set) => { for (let h = 14; h >= 5; h--) if ([0, 1, 2, 3, 4].every((k) => set.has(h - k === 1 ? 14 : h - k))) return h; return 0; };
/** Best hand of a set of 5 to 9 distinct cards, by counting. */
function rate(cs) {
  const n = Array(15).fill(0), suits = [[], [], [], []]; for (const c of cs) { n[c >> 2]++; suits[c & 3].push(c >> 2); }
  const rs = []; for (let r = 14; r > 1; r--) if (n[r]) rs.push(r);
  const fl = suits.find((s) => s.length >= 5)?.sort((a, b) => b - a), sf = fl && top(new Set(fl)); if (sf) return [8, sf];
  const kick = (k, ...not) => rs.filter((r) => !not.includes(r)).slice(0, k), of = (k) => rs.filter((r) => n[r] >= k);
  const q = of(4)[0]; if (q) return [7, q, ...kick(1, q)];
  const t = of(3)[0], p = of(2).filter((r) => r !== t); if (t && p.length) return [6, t, p[0]];
  if (fl) return [5, ...fl.slice(0, 5)]; const st = top(new Set(rs)); if (st) return [4, st];
  if (t) return [3, t, ...kick(2, t)]; if (p.length > 1) return [2, p[0], p[1], ...kick(1, p[0], p[1])]; if (p.length) return [1, p[0], ...kick(3, p[0])];
  return [0, ...rs.slice(0, 5)];
}
function score(cards) {
  if (!Array.isArray(cards) || cards.length < 5 || cards.length > 7) throw new Error('count');
  const real = cards.filter((c) => c !== '*').map((c) => { if (typeof c !== 'string' || c.length !== 2 || !R.includes(c[0]) || !S.includes(c[1])) throw new Error('card'); return ((R.indexOf(c[0]) + 2) << 2) | S.indexOf(c[1]); });
  const j = cards.length - real.length; if (j > 2 || new Set(real).size !== real.length) throw new Error('cards');
  const free = []; for (let c = 8; c < 60; c++) if (!real.includes(c)) free.push(c);
  if (!j) return rate(real); let m = null; const see = (h) => { if (!m || lex(h, m) > 0) m = h; };
  free.forEach((c, i) => { if (j === 1) see(rate([...real, c])); else for (let k = i + 1; k < free.length; k++) see(rate([...real, c, free[k]])); });
  return m;
}
export const best = (cards) => { const [n, ...ranks] = score(cards); return { name: NAMES[n], ranks }; };
export const compare = (a, b) => Math.sign(lex(score(a), score(b)));
