# Architecture

Conclave has three parts. Each does one thing.

```mermaid
flowchart LR
  U[You, in a T3 Code chat] -->|/conclave build me …| H
  subgraph T3 Code
    H["Hands: the chat's agent<br/>follows the Skill"]
    C1[Child task]
    C2[Child task]
  end
  H <-->|one action at a time| B["Brain: Conclave MCP server<br/>plans, routes, checks"]
  H -->|delegate_task| C1 & C2
  B -->|briefs| F[("~/.conclave/runs")]
  C1 & C2 -->|results| F
  F --> B
  B --> V[Sandbox and headless browser]
```

| Part | Where | What it does |
|---|---|---|
| **Front door** | `skill/SKILL.md` | Tells any T3 agent how to run the loop. Contains no model names and no logic. |
| **Brain** | `packages/core`, `packages/mcp` | Reads accounts, picks models, writes briefs, validates results, runs checks, returns the next exact action. |
| **Hands** | The agent in your chat | Calls T3's own tools (`delegate_task`, `task_status`, `html_render`, `schedule_task`) with the arguments it is given. |

The brain makes no model calls and holds no credentials. All model work happens in T3 child tasks, on accounts you ticked.

## Why the chat's agent never chooses a model

A model that picks its own colleagues is neither repeatable nor safe for your accounts. Conclave returns the full `delegate_task` arguments. When T3 reports which account and model ran, Conclave compares them with what it asked for. A mismatch stops the run.

## Code map

| Path | Contents |
|---|---|
| `packages/core/src/council/host.ts` | Reads T3's account list, tolerantly |
| `…/council/plan.ts` | Request type, modes, stages |
| `…/council/router.ts` | Model and account choice, spread, independence |
| `…/council/machine.ts` | The run: start, next, report, resume, cancel |
| `…/council/limits.ts`, `pools.ts`, `usage.ts` | Limit messages, pools, estimates and measurements |
| `…/council/briefs.ts` | What children are told, and the shape of what they return |
| `…/council/workspace.ts` | Private copies and patches |
| `…/council/verify.ts`, `sandbox.ts` | Browser, tests, citations, containment |
| `…/council/cards.ts`, `report.ts` | In-chat cards and the one-file report |
| `…/setup/` | Install, uninstall, doctor |
| `…/radar/` | Public benchmark sources and scoring |
| `packages/mcp` | The MCP tools, prompts and instructions |
| `packages/cli` | Maintenance commands, and the bundle that ships |

## Data on disk

Everything is in `~/.conclave` (change it with `CONCLAVE_HOME`).

| Path | Contents |
|---|---|
| `preferences.json` | Remembered accounts, mode, budgets (`schemaVersion: 2`) |
| `usage.json` | Counted units, learned capacity, cooldowns (`schemaVersion: 2`) |
| `runs/<id>/` | `run.json`, briefs, results, cards, output |
| `audit.jsonl` | Append-only log of every approval, task and mismatch |
| `radar/` | Cached public benchmark data |
| `app/`, `bin/`, `install.json`, `backups/` | The installed app, and what the installer changed |

**Migrations.** `version.json` records the data version. Files from 0.x are moved to `legacy-v1/` and never read. An unreadable preferences file is set aside, and Conclave asks again; it never guesses which accounts are allowed.
