# Conclave Decisions Log

Dated architectural and engineering decisions, evidence, and trade-offs.

## 2026-12-25 — D001: Keep Working Name `conclave` and Standalone Monorepo Architecture (superseded by D005)
- **Context:** Checked local `~/Projects/conclave` (absent) and GitHub `YaBoiPolygon/conclave` (404). T3 Code is an agent session client; forking it would couple core orchestration, routing, and evaluation to T3's desktop release cycle.
- **Decision:** Keep the concise, distinctive name `conclave` and build a standalone TypeScript npm-workspaces monorepo (`packages/core`, `packages/cli`, `packages/web`, `packages/mcp`, `bench`, `docs`) exposing a CLI, localhost React/Vite dashboard, and stdio MCP server.
- **Trade-offs:** Requires building a dedicated lightweight dashboard UI, but guarantees one canonical engine, zero upstream merge friction, clean offline reproducibility, and native MCP integration across Claude Code, Codex, Antigravity, and T3 Code.

## 2026-12-25 — D002: Pure-JS ZIP & CSV Parsing with Built-in `node:zlib`
- **Context:** Epoch AI publishes `benchmark_data.zip` (~2.53 MB, ~95 entries) and LiveBench publishes CSV/JSON. Installing native C++ zip/sqlite bindings increases install fragility across clean clones and NixOS environments.
- **Decision:** Implement a strict, bounded pure-JS ZIP central-directory reader using `node:zlib` (`inflateRawSync`) with explicit caps on entry count, compressed/decompressed bytes, and path-traversal / zip-slip rejection, paired with atomic filesystem JSON/JSONL persistence.
- **Trade-offs:** Slightly more internal parser code (~150 lines), but zero native build dependencies, deterministic security boundaries, and instant clean-clone installs on Node 24.

## 2026-12-25 — D003: One heavy job at a time, reuse an installed browser (superseded by D014)
- **Decision:** Limit heavy subprocesses to one at a time and use `playwright-core` with a browser that is already installed.

## 2026-12-25 — D004: Pool-aware quota guard for one CLI (superseded by D008)
- **Decision:** Track separate usage pools inside one account and route around an exhausted pool.

---

# Conclave 2.0 (2026-12-28)

D001, D003 and D004 describe 0.1 and are superseded by D005, D014 and D008. D002 still holds.

## D005: T3 Code is the host; Conclave is a brain and a Skill
- **Context:** 0.1 started provider CLIs itself. It could not see T3 accounts, spent usage outside T3 and needed its own sign-ins.
- **Decision:** A Skill (front door), an MCP server (brain) and the chat's own agent with T3's tools (hands). The brain returns one exact next action. The conductor never picks a model. All CLI and API adapters are deleted.
- **Trade-offs:** T3 Code is required. A conductor turn is spent between stages.

## D006: Briefs and results travel as files
- **Context:** `delegate_task` takes text from the conductor. Passing whole briefs through it would cost output tokens at every stage, and a model retyping a brief can change it.
- **Decision:** The brain writes briefs to `~/.conclave/runs/<id>/`. The child gets a short pointer and writes a result file, which the brain validates. If a child cannot write there, it may reply with the JSON.
- **Trade-offs:** Children need read and write access to that folder. In restricted T3 permission modes they ask for approval; `doctor` says so.

## D007: `conclave_report` returns the next action
- **Decision:** One round trip per step instead of two. `conclave_next` exists for `continue` and for recovery. Cards ride on the action they belong to. The suggested `conclave_setup_status` and `conclave_plan_preview` became `conclave_doctor` and `planOnly`, because every tool description costs every session tokens.

## D008: Pools are learned, with a small table of hints
- **Decision:** `pools.ts` knows three drivers with one or two pools each. Any other driver gets one pool per account. Capacity starts as a round guess and is corrected by real limit messages. No plan sizes are assumed.

## D009: Usage comes from `t3 usage limits`, or is an estimate
- **Context:** Agents get no usage numbers from T3's tools. T3 Code 0.1.18 added `t3 usage limits`, a documented JSON command. Older versions read `usage` as a folder name and start a server.
- **Decision:** Check the version first, then use that command. Otherwise estimate and label it. T3's database and caches are never read, and provider usage commands are not called.

## D010: Private copies, and a patch at the end
- **Decision:** Conclave makes its own git worktrees from a commit object that includes uncommitted and new files, except secrets. The user's index, branches and stash do not change. The result is a patch; the user decides whether to apply it. T3's own worktree isolation leaves uncommitted work out, so it is not used.

## D011: The dashboard is gone
- **Decision:** Everything a user needs is in the chat. `conclave report <run>` writes one HTML file. The React app and its server, a third of the install, are deleted.

## D012: "Verified" has to be earned
- **Decision:** Five labels. *Verified* needs a passed check that the author did not write. *Checked* means only the author's tests passed. *Reviewed* means only a critic approved. *Unverified* and *Open issues* say what they mean. A skipped check never counts as a pass.
- **Also:** if a reviewer's browser test cannot find a label it guessed, the test is skipped and not failed. Labels agreed in Max's plan are strict.

## D013: Install from a GitHub release
- **Context:** The package name is not published on npm.
- **Decision:** `npx <release tarball URL> install` copies the app to `~/.conclave/app`, so no npx cache is needed later. On T3 Code 0.1.14+ it registers once, in T3's own settings. Older versions need each agent's config file. After a T3 update, running install again moves the entry.

## D014: Sandboxes per system
- **Decision:** bubblewrap on Linux, `sandbox-exec` on macOS, both proven by a probe before use. With no working sandbox, generated code is not run unless the user allows it. Windows has none; WSL2 does.
- **Browser:** its own sandbox is on, falling back only where the system cannot nest it, and the card says so. Pages cannot reach the network.

## D015: Limits stop at a checkpoint by default
- **Decision:** Only a failed task can be a limit; finished text that mentions limits is not. A limited pool is left alone until its reset, or 30 min, 1 h, 2 h, 5 h if none is given. "Best model first" stops and asks. "Spread evenly" continues if every open stage stays within the mode's quality floor. Named hot spares take over the same model without asking.
