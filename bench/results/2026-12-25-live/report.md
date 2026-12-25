# Conclave Benchmark Report — `2026-12-25-live`

- **Provenance:** `LIVE`
- **Generated:** `2026-12-25T03:30:47.579Z`
- **Git SHA:** `22625e3`
- **Pinned Radar Snapshot:** `radar-2026-12-25T02-15-24-584Z`
- **Tasks Evaluated:** `n = 4`

## System Summary (Objective Grading)

| System | Passed / n | Pass Rate (Wilson 95% CI) | Mean Score | Mean Calls | Mean Tokens | Mean Wall Time |
|---|---:|---:|---:|---:|---:|---:|
| **B1: Single Strongest (1-shot)** (`b1_strongest`) | 3 / 4 | 75.0% [30–95%] | 93.8 | 1.0 | 16,882 | 54.1s |
| **B2: Alt-Lab Frontier (1-shot)** (`b2_alt_frontier`) | 4 / 4 | 100.0% [51–100%] | 100.0 | 1.0 | 44,485 | 60.7s |
| **B3: Matched Self-Refine (Single Lab)** (`b3_self_refine`) | 4 / 4 | 100.0% [51–100%] | 100.0 | 2.0 | 35,085 | 106.1s |
| **Conclave Team (Cross-Lab + Verify)** (`conclave_team`) | 4 / 4 | 100.0% [51–100%] | 100.0 | 2.8 | 52,106 | 120.2s |

## Paired Comparisons — Conclave Team vs Baselines

| Baseline | Team Wins | Ties | Team Losses | Mean Score Delta | Paired Bootstrap 95% CI |
|---|---:|---:|---:|---:|---:|
| `b1_strongest` | 1 | 3 | 0 | +6.3 pts | [0.0, 18.8] |
| `b2_alt_frontier` | 0 | 4 | 0 | +0.0 pts | [0.0, 0.0] |
| `b3_self_refine` | 0 | 4 | 0 | +0.0 pts | [0.0, 0.0] |

> **Note (b1_strongest):** Pilot sample size n=4 (<8); bootstrap CI is directional only, not definitive significance.
> **Note (b2_alt_frontier):** Pilot sample size n=4 (<8); bootstrap CI is directional only, not definitive significance.
> **Note (b3_self_refine):** Pilot sample size n=4 (<8); bootstrap CI is directional only, not definitive significance.

## Per-Task Breakdown

| Task | Class | System | Verdict | Score | Calls | Wall Time | Models Used | Verification Summary |
|---|---|---|---|---:|---:|---:|---|---|
| `bugfix-lru-ttl-v1` | `debugging` | `b1_strongest` | PASS | 100 | 1 | 23.2s | `gpt-6-astra` | Hidden bwrap tests: 6/6 passed |
| `bugfix-lru-ttl-v1` | `debugging` | `b2_alt_frontier` | PASS | 100 | 1 | 47.5s | `gemini-helium-high` | Hidden bwrap tests: 6/6 passed |
| `bugfix-lru-ttl-v1` | `debugging` | `b3_self_refine` | PASS | 100 | 2 | 42.3s | `gpt-6-astra` | Hidden bwrap tests: 6/6 passed |
| `bugfix-lru-ttl-v1` | `debugging` | `conclave_team` | PASS | 100 | 3 | 207.8s | `gpt-6.3-astra, gemini-4-neon-xhigh` | Hidden bwrap tests: 6/6 passed |
| `math-markov-absorbing-v1` | `quantitative_reasoning` | `b1_strongest` | PASS | 100 | 1 | 15.8s | `gpt-6-astra` | Exact recomputation verified: 6/6 Markov quantities match within 1e-4 |
| `math-markov-absorbing-v1` | `quantitative_reasoning` | `b2_alt_frontier` | PASS | 100 | 1 | 18.8s | `gemini-helium-high` | Exact recomputation verified: 6/6 Markov quantities match within 1e-4 |
| `math-markov-absorbing-v1` | `quantitative_reasoning` | `b3_self_refine` | PASS | 100 | 2 | 34.2s | `gpt-6-astra` | Exact recomputation verified: 6/6 Markov quantities match within 1e-4 |
| `math-markov-absorbing-v1` | `quantitative_reasoning` | `conclave_team` | PASS | 100 | 2 | 42.3s | `gemini-4-neon-xhigh, gpt-6-astra` | Exact recomputation verified: 6/6 Markov quantities match within 1e-4 |
| `research-corpus-synthesis-v1` | `research` | `b1_strongest` | PASS | 100 | 1 | 13.7s | `gpt-6-astra` | 7/7 grounding, citation, and contradiction checks passed (177 words) |
| `research-corpus-synthesis-v1` | `research` | `b2_alt_frontier` | PASS | 100 | 1 | 24.9s | `gemini-helium-high` | 7/7 grounding, citation, and contradiction checks passed (268 words) |
| `research-corpus-synthesis-v1` | `research` | `b3_self_refine` | PASS | 100 | 2 | 24.5s | `gpt-6-astra` | 7/7 grounding, citation, and contradiction checks passed (186 words) |
| `research-corpus-synthesis-v1` | `research` | `conclave_team` | PASS | 100 | 3 | 51.8s | `gemini-helium-high, gpt-6.3-astra` | 7/7 grounding, citation, and contradiction checks passed (244 words) |
| `web-ecommerce-storefront-v1` | `app_building` | `b1_strongest` | FAIL | 75 | 1 | 163.7s | `gpt-6-astra` | 3/4 checks passed (axe-accessibility: 1 serious/critical axe violation(s): label-content-name-mismatch (Elements must have their visible text as part of their accessible name)) |
| `web-ecommerce-storefront-v1` | `app_building` | `b2_alt_frontier` | PASS | 100 | 1 | 151.4s | `gemini-helium-high` | Playwright + axe-core verified: 4/4 checks passed |
| `web-ecommerce-storefront-v1` | `app_building` | `b3_self_refine` | PASS | 100 | 2 | 323.4s | `gpt-6-astra` | Playwright + axe-core verified: 4/4 checks passed |
| `web-ecommerce-storefront-v1` | `app_building` | `conclave_team` | PASS | 100 | 3 | 178.8s | `claude-sonnet-5-6, gemini-helium-high` | Playwright + axe-core verified: 4/4 checks passed |

## Protocol Notes & Limitations

- Executed in strictly isolated LIVE provenance (never mixed with replay or synthetic results).
- Grading harnesses (hidden bwrap unit tests, exact Markov recomputation, citation grounding audit, Playwright + axe-core) execute completely outside model-visible workspaces.
- Reachable live adapters at run time: claude-cli (Anthropic), codex-cli (OpenAI), agy-cli (Google DeepMind).
- Pilot sample size n=4; Wilson 95% CIs and paired bootstrap intervals are reported transparently alongside exact wins/ties/losses.
- Total calls recorded in quota ledger delta: {"codex-cli":26,"claude-cli":3,"agy-cli":13} (nightly ceilings: claude=30, codex=30, agy=80).
