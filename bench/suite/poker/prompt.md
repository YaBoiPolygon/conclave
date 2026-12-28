Write `solution.mjs`, an ES module exporting `best(cards)` and `compare(a, b)`.

- A card is a rank `2`–`9`, `T`, `J`, `Q`, `K`, `A` and a suit `s`, `h`, `d`, `c`, for example `Th`. `*` is a joker, which stands for any one card that is **not** among the other cards given, and no two jokers stand for the same card.
- `cards` is an array of 5 to 7 cards with at most 2 jokers. `best` returns `{name, ranks}` for the best five-card hand.
- Names, from best to worst: `straight flush`, `four of a kind`, `full house`, `flush`, `straight`, `three of a kind`, `two pair`, `pair`, `high card`. There is no five of a kind.
- `ranks` is an array of numbers, 2 to 14, that decides between equal names: the ranks of the hand, largest groups first and higher ranks first within groups of one size, each group once. So a full house of tens over twos is `[10, 2]`, a pair of nines with A, 5, 3 is `[9, 14, 5, 3]`. Straights and straight flushes have only their highest rank; in A-2-3-4-5 that is 5.
- `compare(a, b)` takes two such card arrays and returns 1, 0 or -1.
- Throw an `Error` for an invalid card, a duplicate, a wrong number of cards or more than 2 jokers. Do not change the input.
- 300 calls of `best` with 7 cards and 2 jokers must take well under 10 seconds.
