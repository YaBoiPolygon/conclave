# Protocol 1

The MCP server and the conducting agent talk in single actions. The server owns all state, so a conductor that forgets everything can call `conclave_next` and carry on.

## Tools

| Tool | Purpose |
|---|---|
| `conclave_start` | New run from `request`, `projectDir`, optional `planOnly` |
| `conclave_sync_accounts` | Takes the raw `orchestrator_capabilities` result |
| `conclave_report` | Takes one or more `{actionId, result}`; returns the next action |
| `conclave_next` | The current action, for `continue` and for recovery |
| `conclave_resume`, `conclave_cancel` | Continue or end a stopped run |
| `conclave_accounts`, `conclave_preferences` | Show usage; show or change remembered choices |
| `conclave_history`, `conclave_radar`, `conclave_doctor` | Past runs, benchmark data, setup check |

Prompts: `council`, `council-plan`.

## Actions

Every action has `runId`, `protocol`, `type`, `do` (one instruction in words) and sometimes a `card`.

| `type` | The conductor |
|---|---|
| `sync` | Reads T3's accounts and passes them on |
| `ask` | Shows `questions` with checkboxes, or posts `plainText` |
| `delegate` | Calls `delegate_task` once per task with exactly `arguments` |
| `wait` | Ends its turn. T3 wakes it when a child finishes |
| `continue` | Calls `conclave_next`; a slow local check is done or under way |
| `schedule` | Calls T3's `schedule_task`, to resume after a limit resets |
| `pause` | Tells the user `message` and stops |
| `final` | Posts `message` unchanged |

## A normal run

```mermaid
sequenceDiagram
  actor U as You
  participant H as Chat agent
  participant B as Conclave
  participant T as T3 Code
  U->>H: /conclave build me a tip calculator page
  H->>B: conclave_start
  B-->>H: sync
  H->>T: orchestrator_capabilities
  H->>B: conclave_sync_accounts
  B-->>H: ask (accounts, mode)
  H->>U: checkboxes
  U-->>H: choices
  H->>B: conclave_report
  B-->>H: delegate (plan card + exact arguments)
  H->>T: delegate_task
  B-->>H: wait
  T-->>H: child finished
  H->>B: conclave_report
  Note over B: browser and sandbox checks, no tokens
  B-->>H: delegate (blind critic)
  H->>T: delegate_task
  T-->>H: child finished
  H->>B: conclave_report
  B-->>H: final (card + message)
  H->>U: one answer
```

## A limit

```mermaid
sequenceDiagram
  participant T as T3 Code
  participant H as Chat agent
  participant B as Conclave
  actor U as You
  T-->>H: child failed: "usage limit reached, resets 5:20pm"
  H->>B: conclave_report (error unchanged)
  Note over B: finished stages stay saved,<br/>the pool rests until its reset
  B-->>H: ask (stop card)
  H->>U: swap, wait, continue with less, finish now, cancel
  U-->>H: wait and resume
  H->>B: conclave_report
  B-->>H: schedule (reset + 1 minute)
  H->>T: schedule_task
  T-->>H: at the reset
  H->>B: conclave_resume
  B-->>H: delegate (only the failed stage)
```

## Rules the server enforces

- **Allowlist.** A target outside the approved accounts is never produced. A report naming another account or model stops the run.
- **No double spending.** Each attempt has a fixed `clientRequestId`, `conclave:<run>:<stage>:<attempt>`. T3 returns the existing task if it is sent twice. A resumed run repeats only what is missing.
- **Late results.** A report for a finished or replaced action is logged and ignored. One for an action that never existed is refused; the other reports in the same call still count.
- **Proof of origin.** A result only counts once a report named the chosen account, model and task. A lost answer to `delegate_task` is asked for again with the same `clientRequestId`, never bought again.
- **Recursion.** Child tasks are marked `CONCLAVE-CHILD-TASK`. The Skill and the server's instructions tell them not to start councils. The server refuses a request that carries the mark.
- **Bounded.** `maxChildTasks` (14 by default) covers retries too. A malformed or transient failure is retried once.
- **Untrusted output.** Child results are parsed with strict schemas. Text from one child reaches another only inside a fence, labelled as material.

## Briefs

Briefs carry `v1` and are self-contained: the request, the task, inputs as files, rules, and the JSON to write. The child writes to `runs/<id>/results/<stage>.<n>/result.json`. If it cannot, it may reply with the same JSON.

## Compatibility

`protocol` changes only when an old Skill could misread an action. The installer always writes the matching Skill, and `conclave_doctor` reports a mismatch.
