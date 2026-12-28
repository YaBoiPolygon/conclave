function braces(p) {
  const c = [...p];
  for (let i = 0; i < c.length; i++) {
    if (c[i] === '\\') { i++; continue; }
    if (c[i] !== '{') continue;
    let d = 0, parts = [], cur = '', j = i;
    for (; j < c.length; j++) {
      if (c[j] === '\\') { cur += c[j] + (c[j + 1] ?? ''); j++; continue; }
      if (c[j] === '{' && d++ === 0) continue;
      if (c[j] === '}' && --d === 0) break;
      if (c[j] === ',' && d === 1) { parts.push(cur); cur = ''; } else cur += c[j];
    }
    if (j >= c.length) continue;
    parts.push(cur);
    if (parts.length === 1) {
      const m = /^(-?\d+)\.\.(-?\d+)$/.exec(cur);
      if (!m) continue;
      parts = []; const a = +m[1], b = +m[2];
      for (let k = a; a <= b ? k <= b : k >= b; k += a <= b ? 1 : -1) parts.push(String(k));
    }
    const head = c.slice(0, i).join(''), tail = c.slice(j + 1).join('');
    return parts.flatMap((x) => braces(head + x + tail));
  }
  return [p];
}
function tokens(seg) {
  const c = [...seg], out = [];
  for (let i = 0; i < c.length; i++) {
    if (c[i] === '\\') { out.push({ l: c[++i] ?? '\\' }); continue; }
    if (c[i] === '*') { if (!out.at(-1)?.star) out.push({ star: 1 }); continue; }
    if (c[i] === '?') { out.push({ any: 1 }); continue; }
    if (c[i] === '[') {
      let j = i + 1; const neg = c[j] === '!' || c[j] === '^'; if (neg) j++;
      const set = []; let first = true, closed = false;
      for (; j < c.length; j++) {
        if (c[j] === ']' && !first) { closed = true; break; }
        first = false;
        const one = () => (c[j] === '\\' && j + 1 < c.length ? c[++j] : c[j]);
        const a = one();
        if (c[j + 1] === '-' && c[j + 2] !== undefined && c[j + 2] !== ']') { j += 2; set.push([a, one()]); } else set.push([a, a]);
      }
      if (closed) { out.push({ set, neg }); i = j; continue; }
    }
    out.push({ l: c[i] });
  }
  return out;
}
const hit = (t, ch) => (t.l !== undefined ? t.l === ch : t.any ? true : t.set.some(([a, b]) => ch.codePointAt(0) >= a.codePointAt(0) && ch.codePointAt(0) <= b.codePointAt(0)) !== t.neg);
function segment(toks, name) {
  const s = [...name];
  if (s[0] === '.' && toks[0] && toks[0].l !== '.') return false;
  let i = 0, j = 0, star = -1, mark = 0;
  while (i < s.length) {
    if (j < toks.length && !toks[j].star && hit(toks[j], s[i])) { i++; j++; }
    else if (toks[j]?.star) { star = j++; mark = i; }
    else if (star >= 0) { j = star + 1; i = ++mark; }
    else return false;
  }
  while (toks[j]?.star) j++;
  return j === toks.length;
}
/** Splits on "/" outside of nothing: classes never contain "/". */
function one(pattern, path) {
  const p = pattern.split('/').map((s) => (s === '**' ? null : tokens(s))), s = path.split('/');
  const memo = new Map();
  const go = (i, j) => {
    if (i === p.length) return j === s.length;
    const k = i * 10007 + j; if (memo.has(k)) return memo.get(k);
    let r;
    if (p[i] === null) r = i === p.length - 1 ? (j < s.length || i === 0) && s.slice(j).every((x) => x[0] !== '.') : go(i + 1, j) || (j < s.length && s[j][0] !== '.' && go(i, j + 1));
    else r = j < s.length && segment(p[i], s[j]) && go(i + 1, j + 1);
    memo.set(k, r); return r;
  };
  return go(0, 0);
}
export const match = (pattern, path) => braces(pattern).some((p) => one(p, path));
