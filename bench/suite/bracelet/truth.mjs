export default () => {
  const seen = new Set(); let n = 0; const s = []; const c = [4, 4, 4];
  const visit = () => { if (s[0] === s[11]) return; const w = s.join(''); if (seen.has(w)) return; n++; for (const v of [w, [...w].reverse().join('')]) for (let i = 0; i < 12; i++) seen.add(v.slice(i) + v.slice(0, i)); };
  const go = () => { if (s.length === 12) return visit(); for (let k = 0; k < 3; k++) if (c[k] && s.at(-1) !== k) { c[k]--; s.push(k); go(); s.pop(); c[k]++; } };
  go(); return String(n);
};
