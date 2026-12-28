# Proposal for T3 Code: remaining usage in `orchestrator_capabilities`

*A draft to open as an issue on T3 Code. Not submitted yet.*

## Problem

An agent that uses `delegate_task` cannot see how much of an account is left. It finds out when the child fails, after the work is lost. T3 Code already knows: `t3 usage limits` (0.1.18+) prints it. But an MCP server or agent has to find the right binary, check its version and start a process, and an agent on another machine cannot do that.

## Request

Add an optional `usage` to each provider in `orchestrator_capabilities`, with the fields the command already has:

```json
{
  "providerInstanceId": "…",
  "usage": {
    "checkedAt": "2026-12-28T10:00:00Z",
    "windows": [
      { "id": "session", "label": "5-hour", "usedPercent": 41, "resetsAt": "2026-12-28T14:20:00Z" },
      { "id": "weekly", "label": "Weekly", "usedPercent": 12, "resetsAt": "2027-01-02T09:00:00Z", "modelIds": ["…"] }
    ]
  }
}
```

- `usage` is absent when the provider does not report it.
- `modelIds` is set when a window covers only some models.
- The cached value is enough. No new provider request is needed.
- A setting could hide it from agents.

## Also useful

A structured failure on `task_status`, so tools need not match text:

```json
{ "status": "failed", "failure": { "kind": "usage_limit", "resetsAt": "2026-12-28T14:20:00Z" } }
```

## Who benefits

Any agent that delegates. It can choose an account with room, or ask before starting.
