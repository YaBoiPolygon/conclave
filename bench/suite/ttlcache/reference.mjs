export class TtlCache {
  #m = new Map(); #load = new Map(); #cap; #ttl; #now;
  constructor({ capacity, ttlMs, now }) { if (!Number.isInteger(capacity) || capacity < 1) throw new RangeError('capacity'); this.#cap = capacity; this.#ttl = ttlMs; this.#now = now; }
  #live(key) { const e = this.#m.get(key); if (e && this.#now() >= e.until) { this.#m.delete(key); return undefined; } return e; }
  #sweep() { const t = this.#now(); for (const [k, e] of this.#m) if (t >= e.until) this.#m.delete(k); }
  set(key, value, ttlMs = this.#ttl) {
    this.#load.delete(key); this.#m.delete(key);
    if (!(ttlMs > 0)) return this;
    if (this.#m.size >= this.#cap) { if (this.#next <= this.#now()) this.#rescan(); if (this.#m.size >= this.#cap) this.#m.delete(this.#m.keys().next().value); }
    const until = this.#now() + ttlMs; this.#next = Math.min(this.#next, until);
    this.#m.set(key, { value, until }); return this;
  }
  #next = Infinity;
  #rescan() { this.#sweep(); this.#next = Infinity; for (const e of this.#m.values()) this.#next = Math.min(this.#next, e.until); }
  get(key) { const e = this.#live(key); if (!e) return undefined; this.#m.delete(key); this.#m.set(key, e); return e.value; }
  peek(key) { return this.#live(key)?.value; }
  has(key) { return this.#live(key) !== undefined; }
  delete(key) { this.#load.delete(key); const e = this.#live(key); if (e) this.#m.delete(key); return !!e; }
  clear() { this.#m.clear(); this.#load.clear(); }
  get size() { this.#sweep(); return this.#m.size; }
  keys() { this.#sweep(); return [...this.#m.keys()]; }
  getOrLoad(key, loader, ttlMs) {
    if (this.has(key)) return Promise.resolve(this.get(key));
    const old = this.#load.get(key); if (old) return old.p;
    const job = {}; this.#load.set(key, job);
    job.p = (async () => { try { const v = await loader(key); if (this.#load.get(key) === job) this.set(key, v, ttlMs); return v; } finally { if (this.#load.get(key) === job) this.#load.delete(key); } })();
    return job.p;
  }
}
