---
name: conclave
description: Run a council of the user's own T3 Code models on one request, such as building, fixing, reviewing, researching, writing or maths, with blind critique and local checks. Use when the user types /conclave or asks for Conclave or a council of models.
---

# Conclave

The `conclave_*` tools decide everything. You carry out their actions, one after another.

**If your own task contains `CONCLAVE-CHILD-TASK`, stop reading. Do that task yourself.**

## Commands

| The user says | Do |
|---|---|
| `/conclave <request>` | `conclave_start` with `request` (their words, unchanged, a leading `eco:` or `max:` included) and `projectDir`. Leave its other fields out |
| `/conclave plan: <request>` | the same; it shows a plan and spends nothing |
| `/conclave resume` / `cancel` | `conclave_resume` / `conclave_cancel` |
| `/conclave accounts` or `usage` | `conclave_accounts` |
| `/conclave history` / `doctor` | `conclave_history` / `conclave_doctor` |

If the request depends on this chat ("fix that bug"), add the facts a newcomer needs after the user's words.

## The loop

If your tools load on demand, load `conclave_*`, `delegate_task`, `task_status`, `orchestrator_capabilities`, `html_render` and your question tool first.

Repeat until `type` is `final` or `pause`:

1. If the action has a `card`, call T3's `html_render` with its `path`, `title` and `height`. Do not preview, read or describe it.
2. Do what `do` says:

| `type` | Do |
|---|---|
| `sync` | `orchestrator_capabilities`, then `conclave_sync_accounts` with `runId` and the whole result |
| `ask` | Ask `questions` with your question tool, labels exact, `multiSelect` as given. No such tool: post `plainText` and end your turn. Report the answers |
| `delegate` | T3 wants one `orchestrator_capabilities` call per chat before the first task. Then one `delegate_task` per entry of `tasks`, with its `arguments` exactly as given. Report each result under its `actionId` |
| `wait` | End your turn. When T3 wakes you: `task_status` for the finished task, then report |
| `continue` | `conclave_next` |
| `schedule` | `schedule_task` with `arguments`. Report the result |
| `pause` | Tell the user `message`. End your turn |
| `final` | `task_cancel` each of `cancelTaskIds`, then post `message` unchanged as your answer |

Report with `conclave_report`: `{runId, reports: [{actionId, result}]}`. It returns the next action. Lost your place? `conclave_next` with the `runId`.

## Rules

- Never pick or change a model, account or option. Never retry or replace a child yourself; report what happened.
- Never answer a question for the user, and never tick accounts for them.
- Never do a child's work, read its files or judge its result.
- Pass results unchanged, errors included: `{"status": "failed", "error": "<text>"}`.
- When a child failed, also read the end of its chat with `t3_thread_read` (its `childThreadId`, `limit` 5) and add its last message to the result as `lastMessage`. It often says when a limit resets.
- Stay quiet between actions. The cards and the final message are the output.
- If `conclave_*` tools are missing, say: run `npx https://github.com/YaBoiPolygon/conclave/releases/latest/download/conclave-t3.tgz install`, then "Restart agent session" from T3's command palette.
