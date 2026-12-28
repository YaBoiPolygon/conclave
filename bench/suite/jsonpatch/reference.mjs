const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const put = (o, k, v) => Object.defineProperty(o, k, { value: v, enumerable: true, configurable: true, writable: true });
const clone = (v) => { if (Array.isArray(v)) return v.map(clone); if (v && typeof v === 'object') { const o = {}; for (const k of Object.keys(v)) put(o, k, clone(v[k])); return o; } return v; };
const equal = (a, b) => { if (a === b) return true; if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false; const k = Object.keys(a); return k.length === Object.keys(b).length && k.every((x) => own(b, x) && equal(a[x], b[x])); };
const fail = (m) => { throw new Error(m); };
const ptr = (p) => { if (typeof p !== 'string') fail('path'); if (p === '') return []; if (p[0] !== '/' || /~(?![01])/.test(p)) fail('pointer'); return p.slice(1).split('/').map((s) => s.replace(/~1/g, '/').replace(/~0/g, '~')); };
export function apply(document, patch) {
  let doc = clone(document);
  const child = (o, k) => { if (Array.isArray(o)) { if (!/^(0|[1-9]\d*)$/.test(k) || +k >= o.length) fail('index'); return o[+k]; } if (!o || typeof o !== 'object' || !own(o, k)) fail('missing'); return o[k]; };
  const get = (p) => p.reduce(child, doc);
  const add = (p, v) => {
    if (!p.length) { doc = v; return; }
    const o = get(p.slice(0, -1)), k = p.at(-1);
    if (Array.isArray(o)) { if (k === '-') o.push(v); else { if (!/^(0|[1-9]\d*)$/.test(k) || +k > o.length) fail('index'); o.splice(+k, 0, v); } } else if (o && typeof o === 'object') put(o, k, v); else fail('parent');
  };
  const remove = (p) => { const v = get(p); if (!p.length) { doc = undefined; return v; } const o = get(p.slice(0, -1)); if (Array.isArray(o)) o.splice(+p.at(-1), 1); else delete o[p.at(-1)]; return v; };
  for (const op of patch) {
    if (!op || typeof op !== 'object') fail('operation');
    const p = ptr(op.path), val = () => (own(op, 'value') && op.value !== undefined ? clone(op.value) : fail('value'));
    if (op.op === 'add') add(p, val());
    else if (op.op === 'remove') remove(p);
    else if (op.op === 'replace') { const v = val(); get(p); if (!p.length) doc = v; else { const o = get(p.slice(0, -1)); if (Array.isArray(o)) o[+p.at(-1)] = v; else put(o, p.at(-1), v); } }
    else if (op.op === 'test') { if (!equal(get(p), val())) fail('test'); }
    else if (op.op === 'copy') add(p, clone(get(ptr(op.from))));
    else if (op.op === 'move') { const f = ptr(op.from); if (op.from === op.path) { get(f); continue; } if (p.length > f.length && f.every((x, i) => x === p[i])) fail('into child'); add(p, remove(f)); }
    else fail('op');
  }
  return doc;
}
