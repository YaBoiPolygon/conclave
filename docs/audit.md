# Audit of Conclave 0.1 (before the 2.0 redesign)

Written 2026-12-28, before any 2.0 code. File links point at commit [`73f8908`](https://github.com/YaBoiPolygon/conclave/tree/73f8908).
"Resolution" was added as each item was closed. P0 means "makes the product wrong or untrustworthy", P3 means "polish".

| # | Sev | Finding | Where (at `73f8908`) | Resolution in 2.0 |
|---|---|---|---|---|
| A1 | P0 | **Fake verification.** Research, maths, writing and exam answers "passed" a check labelled `citation` or `recomputation` if they were at least 20 characters long. A run was then reported as `verified`. | `orchestrator/verifier.ts`, end of `verifyWorkspaceDeliverable` | Replaced by real checks. Anything not checked says so, and only deterministic checks can produce "verified". |
| A2 | P0 | **The web verifier only accepts shops.** Every web app had to have product cards, add-to-cart buttons and a checkout form. An invoice app or a calculator always failed, then burned repair calls. | `verifier.ts`, "Functional e-commerce flow check" | Generic checks plus declarative browser steps written by a different model than the author. |
| A3 | P0 | **One account per provider.** Quota, cooldowns and routing were keyed by CLI route, so a second account did not exist. | `quota.ts`, `adapters/registry.ts` | Accounts, pools and models are separate concepts, all discovered at runtime. |
| A4 | P0 | **No consent.** Nothing asked which subscriptions may be spent. | whole CLI/MCP path | Explicit allowlist, enforced where targets are issued. |
| A5 | P0 | **The author's own limits shipped as product limits**: `30/30/80` nightly calls and a 15% floor for one provider. | `quota.ts` `DEFAULT_NIGHTLY_LIMITS`, `MIN_AGY_POOL_FRACTION` | Deleted. Per-run budgets the user sets. |
| A6 | P0 | **Silent fallback to made-up benchmark data.** With no radar cache, a *live* run used the synthetic test snapshot. | `engine.ts`, snapshot resolution (both branches identical) | A run fetches real data or is labelled "no benchmark data" on every card. |
| A7 | P1 | **Resume re-ran everything.** `resumeConclaveRun` started a new run with the leftover budget. | `engine.ts` | Checkpointed state machine; completed stages are never re-issued. |
| A8 | P1 | **Critique findings were marked "fixed" without looking.** | `engine.ts` repair loop | Findings stay "addressed, unconfirmed" unless a later check or audit confirms them. |
| A9 | P1 | **Shrinkage bias in scoring.** An exact-effort profile with 2 observations was pulled to the prior and lost to the same model's better-covered "unknown effort" profile, so asking for *more* effort could lower a score. | `radar/scoring.ts` `scoreModelForVector` | Observations are pooled across efforts with a distance discount. |
| A10 | P1 | **New models vanish.** Identity came only from a hand-written list, so a release newer than the list lost all its benchmark evidence. | `radar/identity.ts` `CANONICAL_MODELS` | Strict structural identity for well-formed names; the list only holds irregular ones. |
| A11 | P1 | **Critics were not blind**, and saw at most 6,000 characters of the work, cut without notice. | `engine.ts` `buildStagePrompt` | Critics get the whole artifact on disk with no author, model or lab. |
| A12 | P1 | **Generated pages ran in a browser with `--no-sandbox` and open network.** | `verifier.ts` launch args | Browser sandbox on by default, and all non-local requests blocked. |
| A13 | P1 | **Linux and Nix only**: `/nix/store` scan, `bwrap` only. | `verifier.ts`, `sandbox.ts` | Portable browser discovery; `sandbox-exec` on macOS; an honest "none" elsewhere. |
| A14 | P1 | **The README leads with CLIs and API keys** and an author-specific setup. | `README.md` | Rewritten around T3 Code. |
| A15 | P2 | `max` added a second lab's draft even where evidence said it was much weaker. | `planner.ts` | Extra drafts are evidence-gated. |
| A16 | P2 | First-match keyword intake: "fix the graph on my dashboard" was a new app. | `intake.ts` | Weighted intake; the caller may state the task type. |
| A17 | P2 | A React dashboard and web server that could not reach T3 accounts were a third of the install. | `packages/web`, `cli/src/server.ts` | Replaced by a static report (ADR D011). |
| A18 | P2 | The headline claim is unproven: with n = 4, Team tied a one-shot alternative and self-refine at 2.8x the calls. | `bench/results/2026-12-25-live` | Stated plainly; new benchmark in `bench/`. |
| A19 | P3 | The secret scanner hardcoded the author's home path as its own rule. | `scripts/secret-scan.mjs` | Generic home-path and account-ID rules. |
| A20 | P3 | Notices, media and decision log describe a single machine. | `DECISIONS.md` D003, `docs/media` | Superseded ADRs marked; media from synthetic accounts. |
