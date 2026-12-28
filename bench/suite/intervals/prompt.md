Write `solution.mjs`, an ES module exporting `schedule(intervals)`.

Each input is `{id: string, start: number, end: number, weight: number}`. Return `{total, ids}`: a set of pairwise compatible intervals with the largest total weight.

- Ignore an interval if any number is not finite, if `end < start`, or if `weight <= 0`.
- A and B are compatible if `A.end <= B.start` or `B.end <= A.start`.
- Ties: fewer intervals first; then the smaller sorted `ids` array, compared element by element with `<`.
- `ids` is sorted ascending. Do not change the input. An empty result is `{total: 0, ids: []}`.
- Weights are integers. 20,000 intervals must take well under 2 seconds.
