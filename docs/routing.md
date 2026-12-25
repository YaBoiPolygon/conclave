# Live Benchmark Radar & Dynamic Routing

## 1. Ingestion Pipeline

Every benchmark source executes a deterministic, bounded pipeline:

`Fetch (conditional ETag/Last-Modified, timeout & redirect caps, origin allowlist)`
`→ Validate Envelope (content-type, byte ceiling, decompression & zip-slip limits)`
`→ Persist Bounded Raw Snapshot`
`→ Parse & Schema-Validate Observations (Zod)`
`→ Resolve Model Identities`
`→ Deduplicate Cross-Site Mirrors`
`→ Score Capabilities & Publish Atomic Snapshot`

Failures (HTTP 403/429/5xx, schema drift, empty parse) are recorded as structured source health events without overwriting last-known-good snapshots. A single-flight lock prevents duplicate concurrent refreshes across CLI and server processes.

## 2. Canonical Identity Model

Conclave separates five orthogonal axes so incompatible entries are never conflated:

1. **Canonical Release ID** (e.g. `anthropic/claude-opus-5.6` vs `anthropic/claude-opus-5.5`, `openai/gpt-6.3-astra` vs `openai/gpt-6.2-sol`)
2. **Reasoning Effort / Mode** (`none`, `low`, `medium`, `high`, `xhigh`, `max`, `unknown`)
3. **Context & Modality Profile** (`text`, `vision`, `tools`, `structured_output`, `context_window`)
4. **Evaluation Harness / Variant** (e.g. `swe-bench-verified` vs `swe-bench-bash-only`, `livebench-2026-12-16`)
5. **Execution Route & Quota Pool** (`claude-cli`, `codex-cli`, `agy-cli:gemini`, `agy-cli:3p`, `openrouter`, `mock`, `replay`)

Exact aliases and confirmed mappings resolve automatically. Fuzzy string matches are never silently merged; they are surfaced under `conclave radar --unresolved` for inspection. Newly discovered catalog models enter a `provisional` state without invented scores.

## 3. Capability Taxonomy

Routing scores are computed over 16 explicit dimensions:

`agentic_coding`, `algorithmic_coding`, `frontend_webdev`, `math`, `reasoning`, `research`, `writing`, `science`, `factuality`, `instruction_following`, `tool_use`, `long_context`, `vision_spatial`, `cad_3d`, `latency`, `reliability`.

Coverage is tracked explicitly per dimension: a high algorithmic coding score is weak evidence for `frontend_webdev`, and missing `cad_3d` or `writing` evidence appears transparently as low observed coverage and wide uncertainty rather than fabricated rank #1.

## 4. Normalization, Shrinkage, and Tie-Breaking

- **Protocol-Aware Normalization:**
  - Percentage / accuracy benchmarks use bounded above-chance scaling `max(0, (s - baseline) / (ceiling - baseline))` mapped to `[0, 100]`.
  - Elo / arena ratings map via a fixed reference logistic scale centered at `1200` (`50 + 50 * tanh((elo - 1200) / 250)`), preventing arbitrary min-max distortion when new models appear.
- **Weighting:** Each observation weight combines source relevance to the target capability, freshness decay (`exp(-ln(2) * ageDays / halfLifeDays)`), harness comparability, and saturation penalty (benchmarks where top models cluster above 97% receive reduced discriminative weight).
- **Deduplication:** Observations sharing `(canonicalModelId, effort, upstreamBenchmarkId, observedDate)` keep the highest-authority primary source rather than double-counting mirrored leaderboards.
- **Empirical-Bayes Shrinkage & Uncertainty:**
  Let `W = sum(w_i)` be the total effective weight for `(model, capability)` and `y_bar` be the weighted mean. With prior mean `mu_0` (population median or conservative neutral `50`) and prior strength `k` (default `2.5`):

  `score = (W * y_bar + k * mu_0) / (W + k)`

  Uncertainty (`±` half-width) combines observation dispersion and inverse square-root effective sample mass `sqrt(sigma_obs^2 / max(1, n_eff) + sigma_prior^2 / (W + k))`. A single noisy benchmark or unverified release cannot leapfrog well-evidenced frontier models.
- **Task Routing & Tie-Breaking:** Given a stage's capability weight vector `v`, candidate utility is the weighted dot product `sum(v_c * score_{m,c})` minus an explicit risk/uncertainty penalty (`lambda * uncertainty`), filtered by hard constraints (reachability, quota headroom >= 15% on `agy` pools, required modalities, exclusions). Candidates within a practical tie band (`<= 1.5` points) break ties by route locality, quota headroom, measured latency, and cross-lab diversity (preferring a distinct lab for critique/verification stages).
