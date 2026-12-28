Write `solution.mjs`, an ES module exporting `apply(document, patch)`: RFC 6902 JSON Patch.

- Return the new document. Never change `document` or `patch`, also not later through shared references: the result shares no objects with either.
- Operations: `add`, `remove`, `replace`, `move`, `copy`, `test`. Any failure throws an `Error`.
- Paths are RFC 6901 pointers: `""` is the whole document, `~1` is `/`, `~0` is `~`. A pointer that is not empty and does not start with `/` is invalid, as is `~` followed by anything else.
- Array indexes are `0` or digits without a leading zero. `-` is only valid for `add` (also as the target of `move` and `copy`) and appends. `add` may insert at `length`, not beyond. Other operations need an existing element.
- `add` on an object sets the member. `replace` and `remove` need it to exist. The parent must exist and be an object or array. Only own members exist: `/toString` does not.
- A member called `__proto__` is ordinary data and must work like any other.
- `move` into its own child is an error. `move` onto itself changes nothing, but the location must exist.
- `test` compares by value: numbers numerically, arrays in order, objects regardless of member order.
- A missing `value` for `add`, `replace` or `test`, a missing `path` or `from`, or an unknown `op` is an error. Other extra members are ignored. `null` is a valid value.
