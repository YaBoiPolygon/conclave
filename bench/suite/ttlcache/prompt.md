Write `solution.mjs`, an ES module exporting `class TtlCache`: a cache with a size limit and expiry.

`new TtlCache({ capacity, ttlMs, now })`. `capacity` is an integer of at least 1, otherwise throw a `RangeError`. `now` is a function returning milliseconds and is the only clock you may use. No timers.

- `set(key, value, ttlMs = the default)` stores an entry, makes it the most recently used, and returns the cache. Setting an existing key replaces value and expiry. A ttl of 0 or less removes the key and stores nothing. `Infinity` never expires.
- An entry is expired when `now() >= time set + ttl`. Expired entries behave as if absent, everywhere.
- `get(key)` returns the value or `undefined` and makes the entry most recently used. It does not extend the expiry. `peek(key)` and `has(key)` do not change the order. A stored `undefined` counts as present for `has`.
- When a new key would exceed the capacity, first remove expired entries. Only if it is still full, evict the least recently used one.
- `delete(key)` returns whether a live entry was removed. `clear()` empties the cache.
- `size` (a getter) counts live entries. `keys()` returns an array of live keys from least to most recently used.
- `getOrLoad(key, loader, ttlMs)` returns a promise. If the key is live, resolve with its value, as `get`. Otherwise call `loader(key)` and store the result, with expiry counted from when it resolved. Concurrent calls for one key share one loader call. If it throws or rejects, all callers get that error, nothing is stored, and the next call tries again. If the key was `set`, `delete`d or `clear`ed while loading, the callers still get the loaded value, but it is not stored, and a call made after that change starts from the new state.
- Keys are compared as in `Map`.
- With 10,000 entries, `get` and `set` must stay fast.
