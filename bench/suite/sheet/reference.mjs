class Err extends Error { constructor(c) { super(c); this.code = c; } }
const FN = ['SUM', 'MIN', 'MAX', 'COUNT', 'AVERAGE', 'IF'];
const col = (s) => [...s].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0);
const name = (n) => { let s = ''; for (; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return s; };
function parse(src) {
  const toks = []; const re = /\s*(?:((?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)|([A-Za-z]+[1-9]\d*)(?![A-Za-z0-9])|([A-Za-z]+)|(<>|<=|>=|[-+*/^(),:=<>]))/y;
  const text = src.trimEnd(); let i = 0;
  while (i < text.length) { re.lastIndex = i; const m = re.exec(text); if (!m) throw new Err('#ERROR!'); toks.push(m[1] ? { n: +m[1] } : m[2] ? { c: m[2].toUpperCase() } : m[3] ? { f: m[3].toUpperCase() } : { o: m[4] }); i = re.lastIndex; }
  let p = 0; const is = (o) => toks[p]?.o === o; const need = (o) => { if (!is(o)) throw new Err('#ERROR!'); p++; };
  const cmp = () => { const a = add(); const o = toks[p]?.o; if (['=', '<>', '<', '>', '<=', '>='].includes(o)) { p++; return { t: 'cmp', o, a, b: add() }; } return a; };
  const bin = (sub, ops) => () => { let a = sub(); while (ops.includes(toks[p]?.o)) { const o = toks[p++].o; a = { t: 'bin', o, a, b: sub() }; } return a; };
  const un = () => { if (is('-') || is('+')) { const o = toks[p++].o; return { t: 'un', o, a: un() }; } return pow(); };
  const pow = () => { const a = atom(); if (is('^')) { p++; return { t: 'bin', o: '^', a, b: un() }; } return a; };
  const mul = bin(un, ['*', '/']); const add = bin(mul, ['+', '-']);
  const atom = () => {
    const k = toks[p++]; if (!k) throw new Err('#ERROR!');
    if (k.n !== undefined) return { t: 'n', v: k.n };
    if (k.c) return { t: 'c', v: k.c };
    if (k.o === '(') { const a = cmp(); need(')'); return a; }
    if (k.f && FN.includes(k.f)) {
      need('('); const args = [];
      if (!is(')')) for (;;) {
        if (k.f !== 'IF' && toks[p]?.c && toks[p + 1]?.o === ':') { const a = toks[p].c; p += 2; const b = toks[p++]?.c; if (!b) throw new Err('#ERROR!'); args.push({ t: 'r', a, b }); } else args.push(cmp());
        if (is(',')) p++; else break;
      }
      need(')');
      if (k.f === 'IF' ? args.length !== 3 : args.length === 0) throw new Err('#ERROR!');
      return { t: 'f', f: k.f, args };
    }
    throw new Err('#ERROR!');
  };
  const out = cmp(); if (p < toks.length) throw new Err('#ERROR!'); return out;
}
export function evaluate(cells) {
  const raw = new Map(Object.entries(cells).map(([k, v]) => [k.toUpperCase(), v])); const memo = new Map(); const busy = new Set();
  const get = (id) => {
    if (memo.has(id)) return memo.get(id);
    if (busy.has(id)) return { e: '#CYCLE!' };
    const text = raw.get(id); let v;
    if (text === undefined || text.trim() === '') v = { v: text ?? null, blank: true };
    else if (!text.startsWith('=')) v = { v: /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(text.trim()) ? +text.trim() : text };
    else { busy.add(id); try { const x = run(parse(text.slice(1))); v = Number.isFinite(x) ? { v: x } : { e: '#VALUE!' }; } catch (e) { if (!(e instanceof Err)) throw e; v = { e: e.code }; } busy.delete(id); }
    memo.set(id, v); return v;
  };
  const run = (n) => {
    if (n.t === 'n') return n.v;
    if (n.t === 'c') { const v = get(n.v); if (v.e) throw new Err(v.e); if (v.blank) return 0; if (typeof v.v !== 'number') throw new Err('#VALUE!'); return v.v; }
    if (n.t === 'un') { const a = run(n.a); return n.o === '-' ? -a : a; }
    if (n.t === 'cmp') { const a = run(n.a), b = run(n.b); return +{ '=': a === b, '<>': a !== b, '<': a < b, '>': a > b, '<=': a <= b, '>=': a >= b }[n.o]; }
    if (n.t === 'bin') { const a = run(n.a), b = run(n.b); if (n.o === '/' && b === 0) throw new Err('#DIV/0!'); const x = n.o === '+' ? a + b : n.o === '-' ? a - b : n.o === '*' ? a * b : n.o === '/' ? a / b : a ** b; if (!Number.isFinite(x)) throw new Err('#VALUE!'); return x; }
    if (n.f === 'IF') return run(n.args[0]) !== 0 ? run(n.args[1]) : run(n.args[2]);
    const xs = [];
    for (const a of n.args) {
      if (a.t !== 'r') { xs.push(run(a)); continue; }
      const [, c1, r1] = a.a.match(/([A-Z]+)(\d+)/), [, c2, r2] = a.b.match(/([A-Z]+)(\d+)/);
      for (let r = Math.min(r1, r2); r <= Math.max(r1, r2); r++) for (let c = Math.min(col(c1), col(c2)); c <= Math.max(col(c1), col(c2)); c++) { const v = get(name(c) + r); if (v.e) throw new Err(v.e); if (typeof v.v === 'number') xs.push(v.v); }
    }
    const sum = xs.reduce((a, b) => a + b, 0);
    if (n.f === 'SUM') return sum; if (n.f === 'COUNT') return xs.length; if (n.f === 'MIN') return xs.length ? Math.min(...xs) : 0; if (n.f === 'MAX') return xs.length ? Math.max(...xs) : 0;
    if (!xs.length) throw new Err('#DIV/0!'); return sum / xs.length;
  };
  // A cell on a cycle poisons whoever met it first, so cycle membership is settled per cell.
  const out = {};
  for (const k of Object.keys(cells)) { memo.clear(); busy.clear(); const v = get(k.toUpperCase()); out[k] = v.e ?? (typeof v.v === 'number' ? v.v + 0 : v.v); }
  return out;
}
