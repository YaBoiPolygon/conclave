const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const bad = (m) => { throw new Error(m); };
function path(s) {
  let up = 0, r = s.trim(); while (r.startsWith('../')) { up++; r = r.slice(3); }
  if (r === '.') return { up, names: [] };
  if (!/^(?:@(?:index|key|first|last)|[^\s.{}#/@!]+(?:\.[^\s.{}#/@!]+)*)$/.test(r)) bad(`path ${s}`);
  return { up, names: r.split('.') };
}
function lex(t) {
  const out = []; let text = '', i = 0; const flush = () => { if (text) out.push({ t: 'text', v: text }); text = ''; };
  while (i < t.length) {
    if (t.startsWith('\\{{', i)) { text += '{{'; i += 3; continue; }
    if (!t.startsWith('{{', i)) { text += t[i++]; continue; }
    const start = i, raw = t.startsWith('{{{', i), close = raw ? '}}}' : '}}', o = raw ? 3 : 2, e = t.indexOf(close, i + o); if (e < 0) bad('unclosed tag');
    const body = t.slice(i + o, e); i = e + close.length; let k; const b = body.trim();
    if (raw) k = { t: 'val', raw: true, p: path(body) }; else if (body[0] === '!') k = { t: 'comment' };
    else if (b[0] === '#') { const m = /^#(if|unless|each)\s+(.+)$/s.exec(b); if (!m) bad('block'); k = { t: 'open', k: m[1], p: path(m[2]) }; }
    else if (b[0] === '/') { if (!/^\/(if|unless|each)$/.test(b)) bad('close'); k = { t: 'close', k: b.slice(1) }; }
    else if (b === 'else') k = { t: 'else' }; else k = { t: 'val', p: path(body) };
    if (k.t !== 'val') {
      const ls = t.lastIndexOf('\n', start - 1) + 1, after = /^[ \t]*(?:\r?\n|$)/.exec(t.slice(i));
      if (after && /^[ \t]*$/.test(start === 0 ? '' : t.slice(ls, start))) { text = text.replace(/[ \t]*$/, ''); i += after[0].length; }
    }
    flush(); out.push(k);
  }
  flush(); return out;
}
function parse(toks) {
  const root = { a: [], b: null }, st = [root]; const add = (n) => { const x = st.at(-1); (x.b ?? x.a).push(n); };
  for (const k of toks) {
    if (k.t === 'text' || k.t === 'val') add(k); else if (k.t === 'open') { const n = { ...k, a: [], b: null }; add(n); st.push(n); }
    else if (k.t === 'else') { if (st.length < 2 || st.at(-1).b) bad('else'); st.at(-1).b = []; } else if (k.t === 'close') { if (st.length < 2 || st.at(-1).k !== k.k) bad('close'); st.pop(); }
  }
  if (st.length > 1) bad('unclosed block'); return root.a;
}
const has = (v, n) => v !== null && v !== undefined && Object.prototype.hasOwnProperty.call(Object(v), n) && !(typeof v === 'string');
function find(sc, { up, names }) {
  let i = sc.length - 1 - up; if (i < 0) return undefined; if (!names.length) return sc[i].v;
  const [f, ...rest] = names;
  if (f[0] === '@') { for (; i >= 0; i--) if (sc[i].m) return sc[i].m[f]; return undefined; }
  while (i >= 0 && !has(sc[i].v, f)) i--; if (i < 0) return undefined;
  return rest.reduce((v, n) => (has(v, n) ? v[n] : undefined), sc[i].v[f]);
}
function run(nodes, sc) {
  let s = '';
  for (const n of nodes) {
    if (n.t === 'text') { s += n.v; continue; } const v = find(sc, n.p);
    if (n.t === 'val') { const x = v === null || v === undefined ? '' : String(v); s += n.raw ? x : x.replace(/[&<>"']/g, (c) => ESC[c]); continue; }
    if (n.k !== 'each') { const yes = !!v && !(Array.isArray(v) && !v.length); s += run((n.k === 'if') === yes ? n.a : n.b ?? [], sc); continue; }
    const es = v && typeof v === 'object' ? (Array.isArray(v) ? Array.from(v, (x, i) => [i, x]) : Object.entries(v)) : [];
    if (!es.length) s += run(n.b ?? [], sc);
    es.forEach(([key, x], i) => { s += run(n.a, [...sc, { v: x, m: { '@index': i, '@key': key, '@first': i === 0, '@last': i === es.length - 1 } }]); });
  }
  return s;
}
export const render = (template, data) => run(parse(lex(template)), [{ v: data }]);
