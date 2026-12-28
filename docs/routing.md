# Routing

How Conclave picks a model for a stage.

1. **Candidates.** Every model of every approved account, minus pools that are resting or full, and models that failed in this run.
2. **Score.** Public benchmarks become scores per ability. A stage weighs abilities: a web page is 50 % front-end, 35 % agentic coding, 15 % instruction following.
3. **Caution.** Utility = score − 0.35 × uncertainty. A new model with one lucky result does not win.
4. **Independence.** Critics and judges prefer another lab ([modes](modes.md#independence)).
5. **Account.** If several accounts offer the model, the emptier pool gets it.
6. **Spread**, if you chose it ([usage](usage.md#spending-strategy)).

The plan card shows the reason and the runner-up. The same inputs always give the same plan.

## New and unknown models

Accounts and models come from T3 at run time. No model list is built in. A model that no benchmark covers is **provisional**: it ranks below measured ones and is labelled "no benchmark data". It is used when nothing measured is available.

## Benchmark data

`conclave radar refresh` fetches public results from Epoch AI, LiveBench, SWE-bench, OpenLM Arena and the OpenRouter catalogue, and Artificial Analysis if you set its key. A run refreshes them when they are old. If a source fails, its last good copy is kept with its date.

- **Names.** Exact and confirmed aliases are merged. Similar names are not guessed.
- **Scales.** Percentages are scaled above chance. Arena ratings use a fixed curve.
- **Weights.** Relevance, age and saturation. The same result on two sites counts once.
- **Thin evidence** is pulled towards the middle and gets a wide ±.

Scores show differences in public tests, not in your task. Many choices are near ties, and the card says so.
