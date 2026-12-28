Write `solution.mjs`, an ES module exporting `render(template, data)`, a small template language.

- `{{ path }}` inserts a value, HTML-escaped: `&`, `<`, `>`, `"` and `'` become `&amp;`, `&lt;`, `&gt;`, `&quot;` and `&#39;`. `{{{ path }}}` inserts it unescaped. Spaces around the path are optional.
- A path is names joined by dots, such as `user.name` or `items.0`. `.` is the current value. The first name is looked up in the innermost scope that has it, then outwards; the rest only inside the value found. Only own properties count, for arrays also `length`. `null`, `undefined` and missing values insert nothing. Other values are inserted with `String()`.
- `{{#if path}}…{{else}}…{{/if}}` and `{{#unless path}}…{{/unless}}`, with an optional `else` in both. False are: missing, `null`, `undefined`, `false`, `0`, `NaN`, `''` and empty arrays. They open no scope.
- `{{#each path}}…{{else}}…{{/each}}` repeats for each element of an array, or each own enumerable value of an object. Inside, the element is the innermost scope, and `@index` (from 0), `@key` (index or property name), `@first` and `@last` are available, also for enclosing loops if not hidden by an inner one. `else` is used for empty or non-iterable values. A string is not iterable.
- `../path` starts one scope further out, relative to the current one; it may be repeated. Beyond the outermost scope there is nothing.
- `{{! comment }}` inserts nothing. `\{{` inserts a literal `{{`, and what follows is ordinary text.
- If a line contains only spaces or tabs and **one** block tag (`#…`, `else`, `/…`) or comment, the whole line disappears, including its line break (`\n` or `\r\n`).
- Inserted values are never parsed again.
- Throw an `Error` for: an unclosed tag, an unclosed or wrongly closed block, an `else` outside a block or twice in one, an unknown block, or an empty or malformed path such as `a..b` or `a b`.
