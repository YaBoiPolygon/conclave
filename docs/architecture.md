# Conclave Architecture

Conclave is a standalone TypeScript monorepo (`Node >= 24`, strict TypeScript, Zod runtime boundaries, pure-JS core dependencies) with one canonical orchestration engine and append-only event stream driving three interfaces: a CLI, a locally served React/Vite instrument-panel dashboard, and a stdio MCP server.

```
                   ┌──────────────────────────────────────────┐
                   │        Entry Points (Thin Shells)        │
                   ├──────────────┬──────────────┬────────────┤
                   │ @conclave/cli│ @conclave/web│@conclave/mcp│
                   │ (CLI + HTTP/ │ (React/Vite  │ (Stdio MCP  │
                   │  SSE server) │  Instrument) │  SDK host)  │
                   └──────┬───────┴──────┬───────┴─────┬──────┘
                          └──────────────┼─────────────┘
                                         ▼
              ┌────────────────────────────────────────────────────┐
              │                   @conclave/core                   │
              ├────────────────────┬───────────────┬───────────────┤
              │ Live Benchmark     │ Team Protocol │ Execution &   │
              │ Radar              │ Orchestrator  │ Containment   │
              │ • Fetch + Envelope │ • Intake      │ • Claude CLI  │
              │ • Zip/CSV/HTML     │ • DAG Planner │ • Codex CLI   │
              │ • Identity Resolve │ • Router      │ • Agy CLI     │
              │ • Shrinkage Scorer │ • Critique    │ • Mock/Replay │
              │ • Atomic Snapshots │ • Verifier    │ • Optional API│
              │                    │ • Repair Loop │ • bwrap Box   │
              └────────────────────┴───────────────┴───────────────┘
                                         │
                                         ▼
              ┌────────────────────────────────────────────────────┐
              │ Atomic Local Store (~/.conclave or $CONCLAVE_HOME) │
              │ • radar/snapshots/<id>.json + raw/ + history.jsonl │
              │ • runs/<runId>/manifest.json + events.jsonl        │
              │ • runs/<runId>/workspace/ + artifacts/             │
              │ • quota/ledger.json (atomic lock + reservations)   │
              └────────────────────────────────────────────────────┘
```

## Workspace Layout

| Path | Role |
|---|---|
| `packages/core` | Canonical domain schemas, radar ingestors & scoring engine, identity resolver, adapter runtime, `bwrap` sandbox & materializer, quota ledger, 7-stage DAG orchestrator, verification runners |
| `packages/cli` | `conclave` executable, subcommands (`radar`, `models`, `doctor`, `serve`, `mcp`, `bench`, `runs`), localhost HTTP + SSE server with Host/Origin validation and launch token auth |
| `packages/web` | React 19 + Vite instrument-panel dashboard (`Run`, `Radar`, `Bench`, `History`), self-hosted OFL fonts (`IBM Plex Sans`, `JetBrains Mono`) |
| `packages/mcp` | Stdio MCP server (`@modelcontextprotocol/sdk`) exposing `conclave_route`, `conclave_radar`, `conclave_models`, `conclave_status`, and opt-in `conclave_run` |
| `bench/` | Pre-registered immutable benchmark tasks, grading harnesses kept outside model-visible workspaces, statistical analyzer, and versioned result manifests |
| `docs/` | Architecture, routing math, team protocol, evaluation design, and captured UI media |

## Security & Containment Boundaries

1. **Subprocess Hygiene:** Every CLI adapter uses `execFile` / `spawn` with argument arrays (`shell: false`), explicit stdin EOF, bounded stdout/stderr ring buffers, process-group `SIGTERM -> SIGKILL` cancellation, and a recursion guard (`CONCLAVE_DEPTH`).
2. **File Materialization:** Structured outputs are validated against strict relative-path rules (rejecting `..`, absolute paths, symlinks, archive escapes, executable hooks, file count and byte caps) before materializing into a fresh private workspace.
3. **OS Sandbox (`bwrap`):** Candidate builds, unit tests, and verification scripts run inside Bubblewrap (`--unshare-net --die-with-parent`, read-only system mounts, private writable workspace, scrubbed environment). A self-test verifies host write denial, credential read denial, and network isolation before reporting containment as verified.
4. **Local Server Hardening:** `conclave serve` binds exclusively to `127.0.0.1`, validates `Host` and `Origin` headers against localhost, requires a per-launch bearer/query token for run execution and artifact routes, and strictly confines artifact downloads inside the authorized run directory.
5. **No Silent Billing:** Local subscriptions (`claude`, `codex`, `agy`) are routed first. Optional remote API adapters (OpenRouter / OpenAI-compatible) are disabled by default and never triggered automatically on a subscription 429 or outage.
