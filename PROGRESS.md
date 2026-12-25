# Conclave Progress Checkpoint

- **Current Phase:** Phase 0/1 — Preflight, Scaffold & Design Docs
- **Last Pushed SHA:** _pending initial clean commit_
- **Live-Check Status:** Preflight read-only CLI checks complete (`claude 2.1.355`, `codex-cli 0.179.0`, `agy 1.6.4`, `bwrap 0.13.1`, Nix Chromium `159.0.8154.112`, `gh` user `YaBoiPolygon`). Zero inference calls consumed.
- **Consumed Call Budget (Nightly Ceilings: 30 Claude / 30 Codex / 80 agy):**
  - Claude: `0 / 30`
  - Codex: `0 / 30`
  - Agy: `0 / 80` (Note: `agy` `3p-5h` pool observed at 0% until `2026-12-25T06:12:29Z`; `gemini-5h` at 65%, `gemini-weekly` at 91%)
- **Finished Evidence:**
  - Verified environment, RAM (~1.9 GiB available), disk (170G free), Node v24.22.3, npm 11.19.1, `bwrap --unshare-net` working with Node 24.
  - Confirmed `~/Projects/conclave` absent and `YaBoiPolygon/conclave` 404 before scaffolding.
  - Created monorepo workspace layout, strict TypeScript config, Vitest, ESLint, secret scanner, GitHub Actions CI, MIT license, `THIRD_PARTY_NOTICES.md`, `VISION.md`, `DECISIONS.md`, and `docs/{architecture,routing,protocol,evaluation}.md`.
- **Known Failures:** None.
- **Exact Next Step:** Add minimal package entrypoints, run `npm install`, verify `typecheck`, `lint`, `test`, `build`, and `secret-scan`, create public repo `YaBoiPolygon/conclave`, and push Milestone 0.
