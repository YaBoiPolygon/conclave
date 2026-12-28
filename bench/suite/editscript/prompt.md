Write `solution.mjs`, an ES module exporting `diff(a, b)` and `unified(a, b, context = 3)`. `a` and `b` are arrays of strings (lines).

- `diff` returns the shortest edit script as an array of `[op, line]`, `op` being `' '`, `'-'` or `'+'`. The number of `-` and `+` entries must be minimal. Within each run of changes between two kept lines, all `-` come before all `+`.
- `unified` returns the hunks of a unified diff as an array of lines, without file headers. It is an empty array if there are no changes.
- A hunk header is `@@ -START,COUNT +START,COUNT @@`. Starts are 1-based. If a count is 1, `,1` is left out. If a count is 0, the start is the number of the line before (0 at the beginning).
- Hunks have up to `context` unchanged lines around changes. Two changes share a hunk if at most `2 * context` unchanged lines are between them. `context` may be 0.
- 5,000 lines on each side with 50 scattered changes must take well under 5 seconds.
