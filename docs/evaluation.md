# Side-by-Side Evaluation Protocol

Conclave treats multi-model superiority as an empirical hypothesis, never an assumption. Literature shows that multi-agent setups can underperform matched-compute self-refinement or single strong models when orchestration overhead, aggregation noise, or judge self-preference dominate (Wang et al. 2024; Li et al. 2025; Smit et al. 2024; Panickssery et al. 2024).

## Pre-Registered Arms

Every evaluation task runs identical inputs, tool scopes, timeout limits, and grading harnesses across comparable arms:

| Arm | Definition | Purpose |
|---|---|---|
| **B1** | Strongest eligible single model from the pinned radar snapshot, 1-shot | Single-model frontier baseline |
| **B2** | Each named eligible frontier model individually, 1-shot | Broad single-model reference |
| **B3** | Same B1 model using self-refine / self-ensemble matched on call & tool budget | Controls for compute/turns vs cross-lab diversity |
| **Team** | Conclave dynamic multi-model protocol at declared depth (`standard` / `max`) | System under test |

### Optional Matched Ablations (Budget Permitting)
- `Team-SingleLab`: same DAG, constrained to one lab (isolates diversity effect).
- `Team-StaticRoute`: same DAG with static non-radar model assignment (isolates live radar routing effect).
- `Team-NoVerify`: verification/repair loop disabled (isolates independent verification effect).

## Pre-Registered Task Suite (`bench/tasks/`)

All tasks carry immutable IDs and version hashes; grading tests and answer keys live outside model-visible workspaces:
1. `algo-interval-scheduler-v1`: Algorithmic coding with hidden edge-case and performance tests.
2. `bugfix-lru-ttl-v1`: Seeded TypeScript repository bugfix with hidden regression suite.
3. `math-markov-absorbing-v1`: Quantitative probability/linear-algebra problem checked by exact rational/floating recomputation.
4. `exam-systems-concurrency-v1`: Multi-part systems reasoning exam with independent verified answer key.
5. `research-corpus-synthesis-v1`: Evidence synthesis strictly over a fixed local source corpus with citation-grounding verification.
6. `writing-rfc-migration-v1`: Technical RFC evaluated against a structured rubric (blinded, order-randomized pairwise judging).
7. `web-ecommerce-storefront-v1`: End-to-end e-commerce storefront verified via Playwright (catalog browse, cart add/remove, quantity & totals, checkout input validation, mobile layout, zero console errors) and `axe-core` accessibility checks.

## Statistical & Reporting Integrity

- **Pinning:** Every run records resolved model IDs, prompt/task version SHA, pinned radar snapshot ID, route, effort, verifier versions, git SHA, and execution mode (`live`, `replay`, or `mock` — never mixed).
- **Quota Pricing:** Before launching a live pilot, the harness computes exact expected calls per adapter and checks quota ceilings before reserving budget. Provider failovers invalidate exact-model comparisons unless pre-specified.
- **Metrics:** Objective pass rates and continuous scores come first. Subjective pairwise judging blinds model origin, evaluates both A/B and B/A orders to detect position bias, prefers an independent lab judge, and reports judge agreement and self-preference limitations.
- **Uncertainty:** Reports exact `n`, paired wins/ties/losses, actual calls/tokens/wall time, Wilson 95% intervals for proportions, and paired bootstrap confidence intervals when `n >= 8`, explicitly flagging small samples.
- **Artifacts:** All JSON, Markdown, and SVG charts in `bench/results/<date>/` are generated deterministically from one canonical manifest and can be regenerated completely offline.
