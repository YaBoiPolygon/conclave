# Conclave Decisions Log

Dated architectural and engineering decisions, evidence, and trade-offs.

## 2026-12-25 — D001: Keep Working Name `conclave` and Standalone Monorepo Architecture
- **Context:** Checked local `~/Projects/conclave` (absent) and GitHub `YaBoiPolygon/conclave` (404). T3 Code is an agent session client; forking it would couple core orchestration, routing, and evaluation to T3's desktop release cycle.
- **Decision:** Keep the concise, distinctive name `conclave` and build a standalone TypeScript npm-workspaces monorepo (`packages/core`, `packages/cli`, `packages/web`, `packages/mcp`, `bench`, `docs`) exposing a CLI, localhost React/Vite dashboard, and stdio MCP server.
- **Trade-offs:** Requires building a dedicated lightweight dashboard UI, but guarantees one canonical engine, zero upstream merge friction, clean offline reproducibility, and native MCP integration across Claude Code, Codex, Antigravity, and T3 Code.

## 2026-12-25 — D002: Pure-JS ZIP & CSV Parsing with Built-in `node:zlib`
- **Context:** Epoch AI publishes `benchmark_data.zip` (~2.53 MB, ~95 entries) and LiveBench publishes CSV/JSON. Installing native C++ zip/sqlite bindings increases install fragility across clean clones and NixOS environments.
- **Decision:** Implement a strict, bounded pure-JS ZIP central-directory reader using `node:zlib` (`inflateRawSync`) with explicit caps on entry count, compressed/decompressed bytes, and path-traversal / zip-slip rejection, paired with atomic filesystem JSON/JSONL persistence.
- **Trade-offs:** Slightly more internal parser code (~150 lines), but zero native build dependencies, deterministic security boundaries, and instant clean-clone installs on Node 24.

## 2026-12-25 — D003: Single-Concurrency Default and Nix Chromium Reuse
- **Context:** Preflight on HP EliteBook 840 G1 (i5-4300U, 4 threads, 7.7 GiB RAM, ~1.9 GiB available RAM, 11 GiB swap) found Chromium `159.0.8154.112` in `/nix/store`.
- **Decision:** Default to concurrency = 1 for heavy subprocesses/builds/browser runs, bound Vitest to `maxForks: 2`, and use `playwright-core` resolving `CHROMIUM_PATH` or the Nix store Chromium binary rather than downloading Playwright's browser bundle.
- **Trade-offs:** Slightly longer sequential execution times, completely avoiding OOM thrashing and redundant 300+ MB browser downloads.

## 2026-12-25 — D004: Strict Pool-Aware Quota Guard for `agy`
- **Context:** Preflight `agy usage --json` revealed two separate quota pools: `Gemini Models` (weekly 91%, 5h 65%) and `Claude and GPT models` (weekly 45%, 5h 0% until `2026-12-25T06:12:29Z`).
- **Decision:** Model `agy` pools explicitly (`agy:gemini` vs `agy:3p`), enforce an automatic >= 15% remaining guard on BOTH 5h and weekly buckets before launching any `agy` batch, and automatically route around exhausted pools without attempting calls that would fail on 429.
- **Trade-offs:** Slightly more complex quota modeling, preventing wasted quota probes and protecting shared subscriptions.
