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
| The tests of generated code failed inside the macOS sandbox, because macOS resolves the current folder by listing its parents. The first real macOS run in CI showed it. | P1 | Fixed: work runs in a copy below the temp folder, where only names can be listed. |
| That fix was not enough: on macOS generated code still could not read its own files, because a deny on `file-read-data` beats a later allow on `file-read*`. CI looked fine since the tests skip without a working sandbox. | P1 | Fixed: reads are allowed under the same operation name, and CI fails when the sandbox does not pass its own test. |
| Agents of other providers needed two things the skill did not say: T3 wants one capabilities call per chat before the first task, and tools that load on demand must be loaded first. | P2 | Fixed after live runs led by Codex, Claude and Antigravity. |
| T3's summary of a failed task left out when a limit resets, so a limit of almost three days was treated as 30 minutes and would have been hit again by every later run. | P1 | Fixed: the failed child's own last message is reported too, and its reset time is used if it is a short limit notice. |
| The benchmark runner made up a task ID when a task ended, so the engine dropped the report as stale and six drafts went to an account that was already empty. | P1 (bench only) | Fixed: it reuses the real ID, and a report that is not accepted is an error. |

| A live run said "Verified" after a repair, but the critic's browser test had passed before the repair too, so it proved nothing about the repaired bugs. (A test by hand showed they were fixed.) | P1 | Fixed: after a serious finding, only a check that failed before and passes now earns "Verified". Critics must also write a test that fails on what they report. |

## Final message

| Found | Severity | Outcome |
|---|---|---|
| The live run's answer described the corrections, not the finished page. The user never saw the first version. | P2 | Fixed in the repair brief. |

## Planning

| Found | Severity | Outcome |
|---|---|---|
| "Write a module that throws on bad input" was read as a bug to fix. | P2 | Fixed. The 20 benchmark requests are now classified correctly. |

## Independent reviews of milestone 6

Two models from other labs than the main author's (GPT-6.3 Astra and Gemini 4 Neon) reviewed the whole difference to `main`, without knowing who wrote it. They reported 41 findings, with a large overlap. We read the code for each and accepted all of them.

| Found | Severity | Outcome |
|---|---|---|
| A generated file named like a Node flag (`--import=…`) ran code outside the sandbox during the syntax check. | P0 | Fixed, with a test that first shows the trick working. |
| A "failed" report without account, model or task could still complete a stage from a result file. | P0 | Fixed: a result counts only after a report named all three. |
| Usage that mixed a provider's reading with our own estimate was shown as measured. Forecasts too. | P0 | Fixed: the reading stays separate and dated. |
| "Verified" could be earned by the author's own tests in an existing project, by quotes that exist, by loosely matching numbers, by a repair that proved nothing, or by a test that never says what should appear. | P0 | Fixed: see [what the label means](docs/modes.md#what-the-result-label-means). |
| Uninstall changed formatting, line endings or empty lists in other programs' settings. | P0 | Fixed: files nobody touched since are restored byte for byte. Otherwise only our entry is cut out. |
| A crash between saving work and saving the run could buy the same task twice. | P1 | Fixed: the finished copy is made once and found again. Usage is counted by attempt. |
| A lost answer from T3 led to a second task with a new ID. | P1 | Fixed: the same request ID is sent again. |
| Two accounts named "Work" and "work" could be mixed up in the picker. | P1 | Fixed: labels are unique without regard to case. |
| Asking to choose accounts again could be skipped after the first page of questions. | P1 | Fixed. |
| "Resume" in one chat could continue another chat's run. | P1 | Fixed: it lists the runs and asks. |
| `plan:` and the saved task limit could be overridden by the chat agent. | P1 | Fixed. |
| The effort cap and the allowed share of a pool were checked in the plan, but not before each task. | P1 | Fixed. |
| Tracked secret files with local edits reached the private copies. | P1 | Fixed. Committed secrets remain in the Git history that a child can read; [security](docs/security.md) says so. |
| Links in a patch, or left by a model, could lead outside the project. | P1 | Fixed: links are refused, and reads and writes check the real path. |
| Without a working browser sandbox, pages ran unprotected. | P1 | Fixed: the check is skipped unless you allowed it. WebSockets and WebRTC are blocked too. |
| Text from a failed attempt entered the next brief as if it were an instruction. | P1 | Fixed. |
| Install could overwrite a server or skill of the same name, make invalid TOML, or forget entries it failed to remove. | P1 | Fixed: files are parsed before and after, and unknown entries are refused. |
| `CONCLAVE_HOME` on a shared folder let uninstall delete other files. | P1 | Fixed: such a folder is refused, and only known names are removed. |
| Smaller: DNS rebinding on cited pages, a schedule failure that looped, a stopped run that kept old choices, `~/.local` visible in the sandbox, model aliases, agent homes from the environment. | P2 | Fixed. |
| The chat agent may turn off the plan confirmation when the user asks. | P2 | Kept: accounts and the task limit still hold. It can no longer allow code to run without a sandbox. |
