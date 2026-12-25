# Conclave

**Evidence-driven multi-model prompt router and team orchestrator — dynamically routed from live public benchmarks, verified across labs, and proven inside local sandboxes.**

[![CI](https://github.com/YaBoiPolygon/conclave/actions/workflows/ci.yml/badge.svg)](https://github.com/YaBoiPolygon/conclave/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-38bdf8.svg)](LICENSE)
[![Node >= 24](https://img.shields.io/badge/Node-%3E%3D24-22c55e.svg)](package.json)
[![TypeScript Strict](https://img.shields.io/badge/TypeScript-strict-38bdf8.svg)](tsconfig.base.json)

Conclave takes any prompt — engineering, debugging, web apps, formal math, research synthesis, or technical writing — classifies its capability profile, plans a stage DAG, and **dynamically routes each stage using live public benchmark evidence** (never hardcoded provider roles). It enforces **cross-lab critique** (`critic.lab ≠ author.lab`), executes deliverables inside **bubblewrap (`bwrap`)** and **Playwright + `axe-core`** verifiers, and exposes everything through a **CLI**, a hardened **localhost-only instrument dashboard**, and a **stdio MCP server**.

![Conclave Instrument Dashboard Walkthrough](docs/media/demo.gif)

> **Provenance note on media:** The walkthrough GIF and Run/History screenshots show a real local execution in `mock` mode (0 live model calls) paired with **live** public benchmark radar data (`radar-2026-12-25T02-15-24-584Z`, 644 observations, 125 profiles) and **real** Playwright + `axe-core` browser verification. The Radar and Bench screenshots show live public benchmark data and the live 4-task paired pilot (`bench/results/2026-12-25-live`).

---

## Why Conclave?

Most multi-agent wrappers hardcode `"use Model X for coding and Model Y for writing"`, skip verification, and silently burn API keys. Conclave takes an instrument-grade approach:

- **Zero hardcoded provider roles:** Every routing decision is derived from a versioned, pinned snapshot of live public benchmarks ([`docs/routing.md`](docs/routing.md)) using empirical-Bayes shrinkage toward a conservative prior, benchmark recency half-life decay, and cross-site mirror deduplication.
- **Explicit uncertainty & diversity:** Stages maximize risk-adjusted utility (`score − λ·uncertainty`) with a hard cross-lab diversity constraint on critique stages (`critic.lab ≠ draft.lab`). Every choice records runners-up, rejected candidates, and the exact benchmark observations that made #1 win.
- **Independent local verification (0 model calls):** Generated code runs inside an isolated `bwrap` OS sandbox (network disabled, host `$HOME` and `/tmp` hidden); generated web apps are booted on a loopback server and audited with real headless Chromium, Playwright functional flows, `axe-core` WCAG checks, and `390×844` mobile overflow checks.
- **Local-subscription first, opt-in billing:** Prefers authenticated local CLI adapters (`claude-cli`, `codex-cli`, `agy-cli`) guarded by an atomic quota ledger, 429 cooldown persistence, and a 15% pool headroom safety floor. Remote paid APIs (`openrouter-api`, `openai-compat-api`) are disabled unless explicitly enabled via `CONCLAVE_ENABLE_REMOTE_API=1`.

---

## Architecture

```text
  Prompt (CLI / Dashboard / MCP)
                │
                ▼
     ┌─────────────────────┐      ┌──────────────────────────────────────────┐
     │  1. Intake & DAG    │      │  Live Public Benchmark Radar (0 calls)   │
     │  Planner            │◄─────┤  Epoch AI · LiveBench · SWE-bench        │
     │  (quick/std/max)    │      │  OpenLM · OpenRouter Catalog (separate)  │
     └──────────┬──────────┘      └────────────────────┬─────────────────────┘
                │                                      │ Pinned snapshot +
                ▼                                      │ Empirical-Bayes scores
     ┌─────────────────────┐                           │
     │  2. Evidence Router │◄──────────────────────────┘
     │  score − λ·σ + ≠lab │───► Runners-up, rejected reasons, fallback list
     └──────────┬──────────┘
                │
                ▼
     ┌─────────────────────┐      ┌──────────────────────────────────────────┐
     │  3. Guarded Adapter │◄────►│  Atomic Quota Ledger & Pool Cooldowns    │
     │  claude / codex /   │      │  (15% agy floor · 429 reset tracking)    │
     │  agy · opt-in APIs  │      └──────────────────────────────────────────┘
     └──────────┬──────────┘
                │ Draft ──► Cross-Lab Critique (≠ lab) ──► Targeted Repair
                ▼
     ┌─────────────────────┐
     │  4. Local Verifier  │  bwrap OS sandbox · Playwright Chromium · axe-core
     │  (0 model calls)    │  Desktop + 390×844 mobile screenshots & PASS gate
     └──────────┬──────────┘
                │
                ▼
       CLI · 127.0.0.1 Dashboard (SSE + Replay) · Stdio MCP Server
```

---

## Quickstart (Clean-Clone Offline Verification — 0 Model Calls)

Conclave builds and verifies completely offline with zero API keys, zero network fetches, and zero model calls:

```bash
git clone https://github.com/YaBoiPolygon/conclave.git
cd conclave
npm ci
npm run build

# Run full offline test suite (unit + radar + sandbox + MCP + real Playwright/axe)
CONCLAVE_OFFLINE_ONLY=1 npm test

# Plan and inspect a dynamic multi-model route with 0 model calls
CONCLAVE_OFFLINE_ONLY=1 node packages/cli/dist/bin.js \
  "Build an accessible specialty coffee storefront with roast filter and cart" --dry-run

# Launch the localhost-only (127.0.0.1) instrument dashboard
CONCLAVE_OFFLINE_ONLY=1 node packages/cli/dist/bin.js serve --port 4173
```

---

## Live Execution & Radar Refresh (Opt-In)

When you want live public benchmark rankings and live multi-model execution via your authenticated local CLIs (`claude`, `codex`, `agy`):

```bash
# 1. Refresh live public benchmark radar (0 model calls; writes ~/.conclave/radar/latest.json)
node packages/cli/dist/bin.js radar refresh
node packages/cli/dist/bin.js radar agentic_coding

# 2. Verify local CLIs, bwrap OS containment, Chromium, and radar cache
node packages/cli/dist/bin.js doctor

# 3. Preview live dynamic routing without spending calls
node packages/cli/dist/bin.js "Fix race conditions in an async LRU-TTL cache" --dry-run

# 4. Run a bounded live cross-lab team (default hard cap: --max-calls 6)
node packages/cli/dist/bin.js "Build an accessible invoice calculator web app" \
  --depth standard --max-calls 6

# Optional: enable billed remote API adapters explicitly (disabled by default)
CONCLAVE_ENABLE_REMOTE_API=1 OPENROUTER_API_KEY=... node packages/cli/dist/bin.js models
```

---

## Instrument-Panel Dashboard

Conclave ships a self-contained React 19 dashboard served strictly on `127.0.0.1` with self-hosted OFL fonts (`IBM Plex Sans` + `JetBrains Mono`), keyboard shortcuts (`1–4`), Server-Sent Events streaming, and zero-call trace replay.

| Execution DAG & Stage Evidence Inspector (`Run` — `mock` verified run) | Live Public Benchmark Radar (`Radar` — live 5-source snapshot) |
|---|---|
| ![Conclave Run DAG and Evidence Inspector](docs/media/run-desktop.png) | ![Conclave Live Benchmark Radar](docs/media/radar-desktop.png) |

| Side-by-Side Live Pilot Results (`Bench` — `2026-12-25-live`) | Zero-Call Event Trace Replay (`History` — `mock` run trace) |
|---|---|
| ![Conclave Live Benchmark Pilot View](docs/media/bench-desktop.png) | ![Conclave Zero-Call History Replay](docs/media/history-desktop.png) |

<details>
<summary>Mobile responsive layout verification (390×844 viewport, 0px horizontal overflow)</summary>

<p align="center">
  <img src="docs/media/mobile-run.png" alt="Conclave Mobile Run View 390x844" width="360" />
</p>

</details>

---

## Stdio MCP Server

Conclave exposes a clean stdio MCP server (`packages/mcp/dist/bin.js`) with JSON-RPC strictly on `stdout` and diagnostics on `stderr`.

### Tools Exposed

| Tool | Model Calls | Description |
|---|---:|---|
| `conclave_route` | `0` | Classify prompt, plan DAG, and return ranked model routing + cross-lab evidence |
| `conclave_radar` | `0` | Query live capability leaders, per-benchmark observations, source health, and unresolved aliases |
| `conclave_models` | `0` | List reachable adapters, models, and live quota pool availability |
| `conclave_status` | `0` | Inspect sandbox containment status, quota ledger counters, cooldowns, and recent runs |
| `conclave_run` | opt-in | Execute a bounded Conclave team run (defaults to `dry-run`; requires `confirmLive: true` for live calls) |

### Client Configuration (Claude Code / Codex / Antigravity / Cursor)

```json
{
  "mcpServers": {
    "conclave": {
      "command": "node",
      "args": ["/absolute/path/to/conclave/packages/mcp/dist/bin.js"],
      "env": {
        "CONCLAVE_OFFLINE_ONLY": "0"
      }
    }
  }
}
```

---

## Live Side-by-Side Benchmark Pilot (`2026-12-25-live`)

To test whether dynamic routing + cross-lab critique + deterministic verification helps over strong single-model baselines, Conclave includes a pre-registered benchmark harness ([`bench/`](bench/)) with immutable task specs, hidden `bwrap` unit tests, analytical Markov recomputation, citation grounding audits, and real Playwright + `axe-core` grading.

![Conclave Live Benchmark Pilot Summary](bench/results/2026-12-25-live/summary.svg)

### Summary (`n = 4` Live Paired Tasks, Pinned Radar `radar-2026-12-25T02-15-24-584Z`)

| System | Passed / n | Pass Rate (Wilson 95% CI) | Mean Score | Mean Calls | Mean Tokens | Mean Wall Time |
|---|---:|---:|---:|---:|---:|---:|
| **B1: Single Strongest (1-shot)** (`gpt-6-astra`) | 3 / 4 | 75.0% [30–95%] | 93.8 | 1.0 | 16,882 | 54.1s |
| **B2: Alt-Lab Frontier (1-shot)** (`gemini-helium-high`) | 4 / 4 | 100.0% [51–100%] | 100.0 | 1.0 | 44,485 | 60.7s |
| **B3: Matched Self-Refine** (`gpt-6-astra × 2`) | 4 / 4 | 100.0% [51–100%] | 100.0 | 2.0 | 35,085 | 106.1s |
| **Conclave Team (Cross-Lab + Verify)** | 4 / 4 | 100.0% [51–100%] | 100.0 | 2.8 | 52,106 | 120.2s |

### Honest Findings & Limitations

- **Real defect caught by independent verification:** On `web-ecommerce-storefront-v1`, B1 (`gpt-6-astra`, 1-shot) failed `axe-core` WCAG verification with a real serious violation (`label-content-name-mismatch`). Both B3 (`323.4s`) and **Conclave Team** (`claude-sonnet-5-6 + gemini-helium-high`, `178.8s` — 45% faster than B3) passed all 4/4 Playwright functional, zero-console-error, `axe-core`, and `390×844` mobile layout checks.
- **Dynamic 3-lab routing in action:** Across the 4 tasks, Conclave Team automatically routed across **OpenAI** (`codex-cli`), **Google DeepMind** (`agy-cli`), and **Anthropic** (`claude-cli`, which automatically resumed routing after its persisted 5-hour rate-limit cooldown cleared at `03:20Z`).
- **Paired comparisons & sample size caveat:** Team vs B1: **1 win, 3 ties, 0 losses** (`+6.3 pts`, bootstrap 95% CI `[0.0, 18.8]`). Team vs B2 and B3: **0 wins, 4 ties, 0 losses**. Because `n = 4` is a quota-bounded pilot with a ceiling effect on 3/4 tasks, results are directional rather than statistically decisive, and multi-stage orchestration carries higher call count (`2.8` vs `1.0`) and wall time on straightforward single-shot tasks. Full raw manifest and per-task grading logs live in [`bench/results/2026-12-25-live/report.md`](bench/results/2026-12-25-live/report.md).

---

## Security, Containment & Secret Hygiene

- **OS-level `bwrap` sandbox:** Code execution and verification run inside bubblewrap with `--unshare-net`, read-only system mounts, empty `/tmp`, hidden host `$HOME`, and strict workspace-only write access — verified empirically by 5 automated containment probes in `conclave doctor` and `packages/core/test/adapters.test.ts`.
- **Hardened local server:** `conclave serve` binds strictly to `127.0.0.1`, validates `Host` and `Origin` headers against DNS rebinding and CSRF, requires a per-launch cryptographic token on mutating/SSE endpoints, and blocks workspace path traversal.
- **Zero-leak repository checks:** `npm run secret-scan` scans tracked files for tokens, keys, private blocks, and local machine path leaks on every commit and CI run.

---

## Documentation & Workspace Layout

```text
packages/
  core/   Live benchmark radar, empirical-Bayes scorer, bwrap sandbox, adapters, DAG orchestrator, Playwright/axe verifier
  cli/    CLI commands (`radar`, `models`, `doctor`, `serve`, `mcp`, `runs`, `bench`) + hardened 127.0.0.1 SSE server
  web/    React 19 + Vite instrument-panel dashboard (self-hosted OFL fonts)
  mcp/    Stdio MCP server exposing 5 routing, radar, status, and opt-in run tools
bench/    7 immutable pre-registered task specs, isolated grading harness, Wilson/bootstrap stats, live pilot results
docs/     Architecture, routing math, protocol, evaluation methodology, and verified dashboard media
```

- [`VISION.md`](VISION.md) — Project philosophy and non-negotiable invariants
- [`DECISIONS.md`](DECISIONS.md) — Architectural Decision Records (ADRs)
- [`docs/architecture.md`](docs/architecture.md) — System boundaries, containment model, and data flow
- [`docs/routing.md`](docs/routing.md) — Empirical-Bayes shrinkage, recency decay, deduplication, and cross-lab selection
- [`docs/protocol.md`](docs/protocol.md) — Event schema, adapter contracts, and MCP protocol details
- [`docs/evaluation.md`](docs/evaluation.md) — Pre-registered side-by-side benchmark methodology
- [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md) — Full data source, software, and font attributions

---

## Third-Party Data & License Attributions

- **Benchmark Data Sources (fetched live on demand, never vendored as stale hardcoded tables):**
  - [Epoch AI](https://epoch.ai/data/ai-benchmarking-dashboard) — licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)
  - [LiveBench](https://livebench.ai/) — public benchmark leaderboard data
  - [SWE-bench](https://www.swebench.com/) — public software engineering evaluation results
  - [OpenLM](https://openlm.ai/) — public leaderboard aggregates
  - [OpenRouter](https://openrouter.ai/) — public model discovery catalog (strictly separated from benchmark quality scores)
- **Bundled Fonts:** IBM Plex Sans and JetBrains Mono via `@fontsource/*` under the [SIL Open Font License 1.1](https://scripts.sil.org/OFL).
- **Conclave Source Code:** Licensed under the [MIT License](LICENSE).
