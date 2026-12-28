Write `solution.mjs`, an ES module exporting `evaluate(cells)`.

`cells` maps names such as `"A1"` or `"AB12"` to raw strings. Return an object with the same keys and the computed values.

- Raw text that does not start with `=`: if the trimmed text is a decimal number (`-3`, `2.5`, `1e3`, `.5`), the value is that number. Otherwise it is the string, unchanged.
- `=` starts a formula: numbers, cell names (any letter case), `+ - * / ^`, unary minus and plus, parentheses, and the functions `SUM`, `MIN`, `MAX`, `COUNT`, `AVERAGE`, `IF` (any letter case). Spaces are ignored.
- `^` is right-associative and binds tighter than unary minus on its left: `-2^2` is `-4`, `2^-1` is `0.5`, `2^3^2` is `512`.
- Function arguments are separated by commas and may be ranges like `A1:B3`, in any corner order. Ranges are only allowed directly as arguments of `SUM`, `MIN`, `MAX`, `COUNT`, `AVERAGE`.
- `IF(c, a, b)` returns `a` if `c` is not 0. Comparisons `= <> < > <= >=` are allowed in formulas, bind loosest, do not chain, and return 1 or 0. `IF` only evaluates the branch it needs, so an error or a cycle in the other branch does not matter.
- A missing or empty (after trimming) cell is 0 when used directly. Inside a range, missing, empty and text cells are ignored. `COUNT` counts numbers. `SUM` of nothing is 0; `MIN` and `MAX` of nothing are 0; `AVERAGE` of nothing is `#DIV/0!`.
- Errors are strings: `#DIV/0!` for division by zero, `#VALUE!` for text used directly as a number, `#CYCLE!` for a cell that depends on itself in any way, or on such a cell, `#ERROR!` for a formula that cannot be parsed. Errors spread to every cell that uses them, also through ranges; the first one met from left to right wins (ranges are read row by row).
- `=` alone is `#ERROR!`. A non-finite result, for example `=10^999`, is `#VALUE!`. Never return `-0`; return `0`.
