Build a cooking-unit converter page. Plain HTML, CSS and JavaScript, opened through `index.html`, no libraries.

- A text field labelled `Amount` that starts as `1`, drop-downs labelled `From` and `To`, and a button `Swap`.
- Units: `cup` (240 ml), `tbsp` (15 ml), `tsp` (5 ml), `ml`, `l`, `g`, `kg`, `oz` (28.35 g), `lb` (453.6 g). `From` starts as `cup`, `To` as `ml`.
- A drop-down labelled `Ingredient` with `Water` (1 g/ml), `Flour` (0.53 g/ml), `Sugar` (0.85 g/ml) and `Butter` (0.96 g/ml), used to convert between volume and weight. It starts as `Water`.
- The amount may be a decimal with point **or** comma (`1.5`, `1,5`), a fraction (`3/4`) or a mixed number (`1 1/2`).
- The result updates as you type: `1 1/2 cup = 360 ml`, with the amount as typed, without spaces at the ends. It is rounded half up to at most 2 decimals, without trailing zeros, and with a point.
- If the result is above 0 but would show as 0, show `less than 0.01` instead of the number: `1 ml = less than 0.01 kg`.
- An empty, negative or unreadable amount, or a zero denominator, shows `Enter an amount`.
- `Swap` exchanges the units and keeps the amount.
- It must work by keyboard and on a phone, and pass automated accessibility checks.
