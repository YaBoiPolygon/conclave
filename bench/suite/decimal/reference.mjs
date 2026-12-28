export function calc(expression, places, mode = 'half-even') {
  if (!Number.isInteger(places) || places < 0 || places > 50) throw new RangeError('places');
  if (!['half-even', 'half-up', 'half-down', 'floor', 'ceil', 'trunc'].includes(mode)) throw new RangeError('mode');
  const bad = () => { throw new SyntaxError('expression'); };
  const toks = []; const re = /\s*(?:(\d+\.?\d*|\.\d+)|([-+*/()]))/y; const text = String(expression).trimEnd(); let i = 0;
  while (i < text.length) { re.lastIndex = i; const m = re.exec(text); if (!m) bad(); toks.push(m[1] ? { n: m[1] } : m[2]); i = re.lastIndex; }
  let p = 0, zero = false;
  const gcd = (a, b) => { while (b) [a, b] = [b, a % b]; return a < 0n ? -a : a; };
  const q = (n, d) => { if (d === 0n) { zero = true; return [0n, 1n]; } if (d < 0n) { n = -n; d = -d; } const g = gcd(n, d) || 1n; return [n / g, d / g]; };
  const sum = () => { let a = prod(); while (toks[p] === '+' || toks[p] === '-') { const s = toks[p++] === '+' ? 1n : -1n, b = prod(); a = q(a[0] * b[1] + s * b[0] * a[1], a[1] * b[1]); } return a; };
  const prod = () => { let a = un(); while (toks[p] === '*' || toks[p] === '/') { const o = toks[p++], b = un(); a = o === '*' ? q(a[0] * b[0], a[1] * b[1]) : q(a[0] * b[1], a[1] * b[0]); } return a; };
  const un = () => { if (toks[p] === '-') { p++; const a = un(); return [-a[0], a[1]]; } if (toks[p] === '+') { p++; return un(); } return atom(); };
  const atom = () => { const t = toks[p++]; if (t === '(') { const a = sum(); if (toks[p++] !== ')') bad(); return a; } if (!t?.n) bad(); const [x, y = ''] = t.n.split('.'); return q(BigInt(x + y || '0'), 10n ** BigInt(y.length)); };
  const v = sum(); if (p < toks.length) bad(); if (zero) throw new RangeError('division by zero');
  const neg = v[0] < 0n, n = (neg ? -v[0] : v[0]) * 10n ** BigInt(places), d = v[1]; let k = n / d; const r = n % d, tie = 2n * r === d, over = 2n * r > d;
  if (r && (mode === 'floor' ? neg : mode === 'ceil' ? !neg : mode === 'trunc' ? false : over || (tie && (mode === 'half-up' || (mode === 'half-even' && k % 2n === 1n))))) k++;
  const s = k.toString().padStart(places + 1, '0');
  return (neg && k ? '-' : '') + (places ? `${s.slice(0, -places)}.${s.slice(-places)}` : s);
}
