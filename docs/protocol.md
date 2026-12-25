# Team Orchestration Protocol

Conclave executes every user request through a 7-stage deterministic state machine backed by an append-only event log (`events.jsonl`) and atomic run manifest (`manifest.json`).

## Stages

1. **Intake:** Classifies the prompt into a primary task class (`app_building`, `algorithmic_coding`, `debugging`, `quantitative_reasoning`, `exam_style`, `research`, `writing`, `design`, `general`), extracts deliverable type, constraints, required modalities, acceptance checks, and call budget. Zero-call dry runs use a local heuristic intake clearly labeled `provisional`.
2. **Plan:** Synthesizes a bounded acyclic graph (DAG) of stages. Each stage declares `id`, `role` (`architect`, `implementer`, `specialist`, `critic`, `synthesizer`, `verifier`, `repairer`), `capabilityWeights`, `dependsOn`, `outputSchema`, and `acceptanceChecks`. Cycles, dangling edges, or budget overruns are rejected before execution begins.
   - `quick`: single best specialist + verification (minimal stages for simple tasks).
   - `standard`: plan/draft + cross-lab critique + verification + bounded repair (default).
   - `max`: multi-candidate parallel/sequential drafting on high-difficulty nodes + cross-lab critique + independent synthesis + verification + up to 3 repair rounds.
3. **Route:** Resolves each stage against the pinned radar snapshot and currently reachable adapters. Produces a complete routing audit: winning `(model, effort, route)`, runner-up candidates, rejected candidates with explicit reasons (quota cooldown, missing modality, excluded provider, low coverage), uncertainty, and lab-diversity status.
4. **Draft:** Executes specialist stages with bounded context slices and isolated scratch/workspace directories. On multi-candidate nodes, candidates are drafted independently before critique to avoid groupthink (*Should We Be Going MAD?*, Smit et al., 2024). Incompatible code patches are compared by verification evidence rather than blindly merged.
5. **Critique & Synthesis:** Assigns a critic from a different model lab whenever reachable (explicitly logging `single_lab_fallback` if unavailable). Critique output is schema-validated as structured findings: `{ id, severity: "high"|"medium"|"low", evidence, location, checkableCorrection }`. Every `high`-severity finding must be either fixed or explicitly dispositioned with evidence.
6. **Verify:** Runs domain-appropriate independent verification:
   - *Code & Web Apps:* typecheck, build, hidden tests inside `bwrap` (`--unshare-net`), plus headless Playwright functional & `axe-core` accessibility audits and mobile/desktop viewport screenshots.
   - *Math / Quantitative:* symbolic/numerical recomputation and exact answer checks.
   - *Exam-Style:* independent candidate agreement + answer-key validation where available.
   - *Research:* citation grounding against provided primary sources with explicit `unverified` flags.
   - *Writing:* structured task-specific rubric scoring.
7. **Repair & Finish:** Applies targeted patches using exact verifier diagnostics (capped at 3 rounds and within run budget), re-runs affected checks, and terminates in one of six explicit statuses: `verified`, `completed_unverified`, `partial`, `blocked`, `unavailable`, or `canceled`.

## Failure, Resume, and Cancellation

- Every stage transitions atomically through `pending → routed → running → completed | failed | skipped | canceled`.
- Interrupting a run (`SIGINT` / `AbortSignal`) terminates the active subprocess group (`SIGTERM → SIGKILL`) and persists a clean checkpoint.
- Resuming a run replays `events.jsonl` to reconstruct completed stages without duplicating finished chargeable calls.
- Malformed structured outputs trigger at most one schema-repair retry within call budget before failing cleanly.
