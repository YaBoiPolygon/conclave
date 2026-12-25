# Third-Party Notices & Data Attribution

Original Conclave source code is licensed under the MIT License (see `LICENSE`).
Conclave integrates with public benchmark sources, open-source packages, and self-hosted fonts under their respective licenses and terms.

## External Benchmark & Discovery Sources (Fetched at Runtime)

Conclave fetches public leaderboard and catalog data at runtime into a local user cache (`~/.conclave/` or `$CONCLAVE_HOME`) and does not redistribute raw third-party benchmark datasets unless explicitly noted with permissive redistribution terms.

- **Epoch AI Benchmarking Hub** (`https://epoch.ai/benchmarks`, `https://epoch.ai/data/benchmark_data.zip`)
  - Attribution: Epoch AI Benchmarking Hub. Data usage follows Epoch AI's published license (typically CC BY 4.0 where indicated in the archive metadata).
- **LiveBench** (`https://livebench.ai/`)
  - Attribution: LiveBench (Abacus.AI & contributors). Contamination-free benchmark scores fetched directly from published static CSV/JSON releases.
- **OpenRouter Models API** (`https://openrouter.ai/api/v1/models`)
  - Attribution: OpenRouter. Used strictly as a model discovery and metadata catalog, kept separate from quality scoring.
- **SWE-bench** (`https://www.swebench.com/`)
  - Attribution: Princeton NLP / SWE-bench team. Variant and harness identities are preserved per observation.
- **OpenLM Chatbot Arena+** (`https://openlm.ai/chatbot-arena/`)
  - Attribution: OpenLM community leaderboard table.
- **Terminal-Bench** (`https://www.tbench.ai/leaderboard`)
  - Attribution: Terminal-Bench contributors.
- **Scale SEAL Leaderboards** (`https://scale.com/leaderboard`)
  - Attribution: Scale AI SEAL Research.
- **Artificial Analysis** (`https://artificialanalysis.ai/data-api/docs`)
  - Attribution: Artificial Analysis (optional, disabled unless `ARTIFICIAL_ANALYSIS_API_KEY` is explicitly provided).

## Bundled Fonts & UI Dependencies

- **IBM Plex Sans** (`@fontsource/ibm-plex-sans`) — SIL Open Font License 1.1 (OFL-1.1)
- **JetBrains Mono** (`@fontsource/jetbrains-mono`) — SIL Open Font License 1.1 (OFL-1.1)
- **React / Vite / Zod / MCP TypeScript SDK / Vitest / playwright-core / axe-core** — MIT / Apache-2.0 / MPL-2.0 (see `package-lock.json` for exact resolved versions).
