Build a page that splits a restaurant bill. Plain HTML, CSS and JavaScript, opened through `index.html`, no libraries.

- Number fields labelled `Bill`, `Tip %` and `People`. They start as 0, 15 and 1.
- A drop-down labelled `Round` with the options `Exact`, `Up to 0.05` and `Up to 1`.
- Results update as you type: `Total: 115.00` (bill plus tip, rounded half up to cents) and `Per person: 38.34`. With `Exact`, the amount per person is rounded **up** to the next cent, so that it always covers the total. The other options round it up to the next multiple of 0.05 or 1. Then `Extra: 0.02`: what is collected beyond the total.
- Amounts are computed without floating-point mistakes and always show two decimals.
- A negative or non-numeric bill or tip, or a number of people that is not a whole number of at least 1, shows the text `Check the numbers` instead of all three results. An empty bill counts as 0.
- A `Reset` button restores the start values.
- It must work by keyboard and on a phone, and pass automated accessibility checks.
