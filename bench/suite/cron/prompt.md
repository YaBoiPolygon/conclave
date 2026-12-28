Write `solution.mjs`, an ES module exporting `next(expression, after)`.

`expression` has five fields: minute, hour, day of month, month, day of week. `after` is a `Date`. Return the first matching time **strictly after** `after` as a `Date`, in **UTC**, with seconds and milliseconds zero. Return `null` if there is none within 8 years.

- Fields: `*`, numbers, ranges `a-b`, lists `a,b`, steps `*/n`, `a-b/n` and `a/n` (from `a` to the maximum).
- Months also accept `JAN` to `DEC`, days of week `SUN` to `SAT`, in any letter case, also in ranges. Day of week is 0 to 7; both 0 and 7 are Sunday. `FRI-MON` style ranges that wrap are invalid, but `5-7` is valid.
- If both day fields are restricted (do not start with `*`), a day matches when **either** matches. Otherwise both must match.
- Throw an `Error` for anything invalid: wrong number of fields, values out of range, a step of 0, an inverted range, empty list items. Extra spaces between fields and around the expression are fine.
