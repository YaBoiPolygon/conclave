# Evaluation

**Question:** does a Balanced council give better results than one good model with the same accounts, and is it worth the extra usage?

## Arms

All arms get the same request. Baselines are built around the council's own first draft, which removes luck between arms and saves usage.

| Arm | What it is |
|---|---|
| **one-shot** | The council's first draft, by the model the router ranks best |
| **other-lab** | One draft by the best model of another lab |
| **self-refine** | The first author reviews and improves its own work, with exactly as many extra child tasks as the council used |
| **eco** | The draft, where no local check failed |
| **council** | What the Balanced run delivered |

*self-refine* is the fair rival. It costs the same and needs one account.

## Tasks

20 tasks in [`bench/suite`](../bench/suite), fixed before the first run: 12 programming, 5 with one exact answer, 3 web pages. They are small, but their rules have many corners, because that is where one pass fails.

- Hidden tests grade each result. No model sees them, and no model grades.
- Every programming task has a reference solution that passes its hidden tests. Exact answers are computed by a program.
- Pages are graded by browser steps, accessibility rules and phone width.
- **Score** is the share of hidden tests passed. **Passed** means all of them.

## Statistics

Pass rates have Wilson 95 % intervals. Score differences are compared task by task, with a paired bootstrap 95 % interval. An interval that includes 0 means **no difference was shown**. Usage units are Conclave's estimates; T3 Code gives no token counts. Model time is from start to result file and includes waiting inside T3.

## Limits of this benchmark

- 20 tasks can show large differences only.
- The tasks have checkable answers. Writing and research are not covered.
- They were written by the maintainer with an AI model, which may favour some models.
- They are public, so future models may have seen them.

## Results

<!-- results:start -->
None yet for 2.0.
<!-- results:end -->

The 0.1 pilot of 2026-12-25 (4 tasks, through provider CLIs, a different design) found no difference to the best baselines: [report](../bench/results/2026-12-25-live/report.md).
