Write `solution.mjs`, an ES module exporting `occurrences(rule, limit)`. It returns an array of dates as `YYYY-MM-DD`.

`rule` is `{start, freq, interval = 1, count, until, byWeekday, byMonthDay, exclude = []}`.

- `start` is `YYYY-MM-DD`. `freq` is `daily`, `weekly`, `monthly` or `yearly`. Return at most `limit` dates in ascending order, none before `start`, none after `until` (inclusive).
- `count` limits the occurrences **before** `exclude` is applied: excluded dates use up the count. `limit` applies after it.
- Weeks start on Monday. With `interval: 2` and `weekly`, weeks are counted from the week that contains `start`. Months and years are likewise counted from that of `start`.
- `byWeekday` is a list such as `['MO', 'FR']`. For `monthly` it may have positions: `'2TU'` is the second Tuesday, `'-1FR'` the last Friday; without a position, every such weekday of the month. For `daily` it filters. Positions with other frequencies are an error. For `yearly`, `byWeekday` is an error.
- `byMonthDay` is a list of numbers, -31 to 31 without 0; `-1` is the last day of the month. Allowed for `monthly` and `daily` (where it filters), otherwise an error. Days a month does not have are skipped. With both `byWeekday` and `byMonthDay`, a date must match both.
- Without these lists, `weekly` uses the weekday of `start`, `monthly` its day of the month, `yearly` its month and day. Months without that day are skipped, so the 31st comes 7 times a year, and 29 February only in leap years.
- `start` itself is only an occurrence if it matches the rule.
- A date appears once, even if several entries match it. Lists may be in any order.
- Throw an `Error` for invalid input: an impossible date, an unknown `freq` or weekday, `interval` or `count` not a positive integer, both `count` and `until`, an empty list, an invalid number.
- A rule that never matches, such as day 30 every 12 months from February, must return an empty array promptly.
