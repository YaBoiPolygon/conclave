# Critique

What we found when we tried to break Conclave 2.0, and what we did about it. **Open** means it is not fixed.

## Engine

| Found | Severity | Outcome |
|---|---|---|
| In a batch of reports, a bad one threw away the good ones before it. Their usage was already counted. | P1 | Fixed: each report is saved at once. Tested. |
| T3 can report that another model did the work (`executedModel`). Conclave stored that and carried on. | P1 | Fixed: a known different model or lab stops the run. Unknown aliases are accepted, because providers use them. Tested. |
| "Finish with what is done" did not cancel a task that was issued but not started. | P2 | Fixed. |
| A real Antigravity limit message was not recognised, so the run treated it as a normal failure. | P1 | Fixed, with the recorded message as a test. |
| Several accounts at their limit meant one question per account. | P2 | Fixed: "Switch as often as needed" moves only between accounts you approved, in this run. |

## Local checks

| Found | Severity | Outcome |
|---|---|---|
| On a slow or busy computer, browser checks ran out of time and were skipped. | P1 | Fixed: time limits follow the measured speed of the computer, and a timeout is tried again once. |
| The tests of generated code fail inside the macOS sandbox. The first real macOS run in CI showed it. | P1 | **Open** |

| A live run said "Verified" after a repair, but the critic's browser test had passed before the repair too, so it proved nothing about the repaired bugs. (A test by hand showed they were fixed.) | P1 | Fixed: after a serious finding, only a check that failed before and passes now earns "Verified". Critics must also write a test that fails on what they report. |

## Final message

| Found | Severity | Outcome |
|---|---|---|
| The live run's answer described the corrections, not the finished page. The user never saw the first version. | P2 | Fixed in the repair brief. |

## Planning

| Found | Severity | Outcome |
|---|---|---|
| "Write a module that throws on bad input" was read as a bug to fix. | P2 | Fixed. The 20 benchmark requests are now classified correctly. |
