# Modes

| Mode | Stages | Child tasks | For |
|---|---|---|---|
| **Eco** | Draft → local checks → repair if a check fails | 1 to 2 | Small, clear jobs |
| **Balanced** | Draft → checks → blind critic from another lab → repair if needed | 2 to 3 | Most work |
| **Max** | Plan with acceptance tests → 2 or 3 competing drafts → checks → 2 blind judges → synthesis → audit → up to 2 repairs | 7 to 10 | High stakes |
| **Auto** | Picks one of these from the request and your free room | | |
| **Plan only** | Shows the plan and forecast, spends nothing | 0 | `/conclave plan: …` |

Local checks cost no tokens. More models do not always mean a better answer, which is why Max asks before it starts, and why a repair that breaks more than it fixes is thrown away.

## What changes per kind of request

| Request | Makers do | Local checks |
|---|---|---|
| **Build** | Finished files, with tests | Page loads, no console errors, phone width, accessibility, acceptance steps; or the project's tests |
| **Fix** | A patch, with a test that fails without it | Tests before and after the change |
| **Review** | 1, 2 or 3 blind reviewers, then a merge | Each finding must point at code that exists |
| **Research** | Claims with links and quotes | Each cited page is opened and the quote looked for |
| **Write** | The text | None. Another model reviews it, so the best label is *Reviewed* |
| **Math** | An answer and a check script | Script in the sandbox; the critic is told to solve it before opening the draft |

## What the result label means

| Label | Meaning |
|---|---|
| **Verified** | Nothing failed, and a check the author did not write covers the result. In your own project that takes your untouched test suite and an approving critic, and for a fix also a new test that fails on the old code. For maths it takes a recomputed answer and a second solver. |
| **Checked** | The checks passed, but part of the work has no independent confirmation: only the author tested it, or a serious problem was repaired and no check proves the repair |
| **Reviewed** | Another model approved, nothing was run |
| **Unverified** | Nothing could be checked, and the card says why |
| **Open issues** | Something still fails, and it is listed |

## Independence

A critic should not share the author's blind spots. Conclave prefers another lab, then another model family, then another model, then a fresh context. It accepts a critic up to 8 points weaker to get there, but never an unmeasured one. The card shows which level you got. With a single account from one lab, Conclave still works, and the card names the weaker level, such as *another model family*.
