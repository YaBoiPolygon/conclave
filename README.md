# Conclave

**One prompt, a team chosen by live evidence.**

Conclave is a live benchmark-driven multi-model prompt router and team orchestrator. Instead of hardcoding static lab roles, Conclave ingests structured observations from independent public leaderboards, resolves model identities and reasoning efforts across sources, routes each stage of a validated task DAG to the strongest reachable specialist team, verifies deliverables inside an OS containment boundary (`bwrap`), and evaluates itself side-by-side against strong matched-budget single-model baselines.

> Status: Initial scaffold & design documents committed. Full implementation in progress — see [`PROGRESS.md`](PROGRESS.md) and [`docs/architecture.md`](docs/architecture.md).

## Documentation

- [Vision & Hypothesis](VISION.md)
- [Architecture & Containment](docs/architecture.md)
- [Live Benchmark Radar & Routing Math](docs/routing.md)
- [7-Stage Team Protocol](docs/protocol.md)
- [Side-by-Side Evaluation Protocol](docs/evaluation.md)
- [Engineering Decisions](DECISIONS.md)
