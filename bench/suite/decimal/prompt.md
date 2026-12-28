Write `solution.mjs`, an ES module exporting `calc(expression, places, mode)`: exact decimal arithmetic. It returns a string.

- `expression`: decimal numbers (`12`, `0.5`, `.5`, `5.`), `+ - * /`, unary `+` and `-` (repeatable), parentheses and spaces. Usual precedence, left to right. Anything else throws a `SyntaxError`. Division by zero throws a `RangeError`.
- Compute with exact fractions. Round only once, at the end, to `places` digits after the point (an integer from 0 to 50, otherwise `RangeError`).
- `mode`: `half-even` (the default), `half-up` (ties away from zero), `half-down` (ties toward zero), `floor`, `ceil`, `trunc`. Anything else throws a `RangeError`.
- The output always has exactly `places` digits after the point, a digit before it, no exponent and no `+`. Never `-0`, `-0.00` or the like: write zero without a sign.
- `1/3*3` with 0 places is `1`. Numbers may have hundreds of digits.
- Errors in `expression` syntax come before division by zero.
