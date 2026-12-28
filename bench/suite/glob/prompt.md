Write `solution.mjs`, an ES module exporting `match(pattern, path)` returning a boolean. The whole path must match. Paths use `/`.

- `*` matches zero or more characters except `/`. `?` matches exactly one character except `/`.
- `**` is special only as a complete path segment: it matches zero or more complete segments. So `a/**/b` matches `a/b` and `a/x/y/b`; `a/**` matches `a/b` and `a/b/c` but **not** `a`; `**` matches every path; `**/a` matches `a`. Anywhere else, `**` acts like `*`.
- `[abc]`, `[a-z]` match one character, never `/`; `[!a]` and `[^a]` negate. A `]` directly after `[` or `[!` is a member. A `-` first or last is a member. An unclosed `[` is an ordinary character.
- `{a,b}` is a choice; choices may be empty, nested, and contain `/` and wildcards. `{1..3}` is a number range, also downwards and with negative numbers. Braces with no comma and no valid range, such as `{a}`, are ordinary characters, as is an unclosed `{`. A choice made of `**` counts as a segment if it is one after expansion.
- `\` makes the next character ordinary. A lone `\` at the end matches a `\`.
- Names starting with a dot: `*`, `?`, `[...]` and `**` do not match a dot at the start of a segment. `.*` does, and so does `.foo/**`.
- Matching is case-sensitive and by Unicode code point: `?` matches `😀`.
- `match('*'.repeat(30) + 'b', 'a'.repeat(60))` must return within a second.
