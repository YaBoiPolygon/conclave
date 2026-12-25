# Conclave — Vision & Scientific Hypothesis

**One prompt, a team chosen by live evidence.**

## Problem

AI capabilities shift faster than static routing tables. A model lab that leads agentic coding or frontend engineering this week can be leapfrogged next week on reasoning, math, or visual layout. Hardcoding roles ("Provider A = reasoning, Provider B = coding") turns an orchestrator into stale folklore almost immediately.

At the same time, single-model prompting leaves measurable capability on the table on multi-dimensional tasks (such as building a verified web application or auditing a subtle bugfix): the model strongest at architectural planning or cross-checking edge cases is often not the same model strongest at UI layout, algorithmic synthesis, or independent code review.

## Core Principles

1. **Live Evidence Over Hardcoded Roles:** Conclave continuously ingests structured, dated observations from multiple independent public benchmark sources (Epoch AI Benchmarking Hub, LiveBench, SWE-bench, OpenLM Arena+, Terminal-Bench, Scale SEAL) and separates discovery catalogs (OpenRouter) from capability scores. Every routing choice cites exact pinned snapshots, uncertainty intervals, and coverage gaps.
2. **Quality Optimization Within Explicit Resource & Containment Bounds:** Conclave routes first across locally installed subscribed CLIs (`claude`, `codex`, `agy`) under strict per-adapter budgets, quota pool awareness, and process/filesystem isolation (`bwrap`), with remote APIs disabled by default and never invoked silently on subscription failover.
3. **Multi-Model Collaboration Is a Testable Hypothesis:** Inspired by Mixture-of-Agents (Wang et al., 2024), *Rethinking Mixture-of-Agents* (Li et al., 2025), *Should We Be Going MAD?* (Smit et al., 2024), Self-Refine (Madaan et al., 2023), RouteLLM (Ong et al., 2024), and LLM judge self-preference studies (Panickssery et al., 2024), Conclave does **not** assume multi-model teams always beat equal-compute single-model self-refinement. Instead, it treats diversity, dynamic routing, and verification as independently testable mechanisms evaluated side-by-side against strong matched-budget baselines (`B1`, `B2`, `B3`).
4. **Independent Verification Over Self-Report:** A provider exit code of `0` is never proof of task completion. Code and web deliverables run inside an OS-contained sandbox (`bwrap` with `--unshare-net`) with hidden tests, typechecks, and headless Playwright + `axe-core` checks; math tasks use recomputation; research claims link primary sources.

## First End-to-End Demo Contract

A single prompt — e.g., building a functional storefront web application — executes a full 7-stage graph:
- **Intake & Plan:** builds a validated DAG with explicit capability weights and acceptance checks.
- **Route:** ranks reachable `(model, effort, route)` candidates from a pinned radar snapshot and records every rejected candidate and diversity choice.
- **Draft & Critique:** produces bounded structured file artifacts in an isolated workspace and requests cross-lab structured critique.
- **Verify & Repair:** runs functional, accessibility (`axe-core`), console-error, and mobile viewport checks via headless Chromium, repairing targeted issues within budget.
- **Inspect:** renders the live DAG, routing rationale, diffs, and verification screenshots in the local instrument-panel dashboard.

Both a deterministic offline demo (`--mock` / `--replay`) and bounded live runs execute through the exact same canonical engine, event stream, and verifier.
