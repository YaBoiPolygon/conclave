<h1 align="center">Conclave</h1>

<p align="center"><b>A council of the models you already pay for, inside T3 Code.</b><br>
One drafts, your computer tests it, another lab's model tries to break it. You get one answer.</p>

<p align="center">
<a href="https://github.com/YaBoiPolygon/conclave/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/YaBoiPolygon/conclave/actions/workflows/ci.yml/badge.svg"></a>
<a href="https://github.com/YaBoiPolygon/conclave/releases/latest"><img alt="Release" src="https://img.shields.io/github/v/release/YaBoiPolygon/conclave"></a>
<a href="LICENSE"><img alt="MIT" src="https://img.shields.io/github/license/YaBoiPolygon/conclave"></a>
</p>

```
/conclave build me a tip calculator page that splits the bill
```

![A run: accounts, plan, and the verified result](docs/media/run.gif)

<sub>Replay with made-up accounts and canned model answers. The cards and the browser checks are the real thing.</sub>

- **Your accounts, your choice.** Tick which T3 accounts a run may use. The rest are never touched.
- **Tested, not just discussed.** Web pages open in a real browser and code runs in a sandbox, at no token cost.
- **Independent review.** The critic comes from another lab when you have a comparable model there, and is not told who wrote the draft.
- **Limits do not lose work.** Finished stages are saved. Swap accounts, wait for the reset, or finish with what is done.
- **No API keys.** T3 Code does the signing in. Conclave never sees a token.

## Set up in 3 steps

You need [T3 Code](https://github.com/pingdotgg/t3code) with at least one signed-in account, and Node.js 22.12 or newer.

**1.** Install:

```bash
npx https://github.com/YaBoiPolygon/conclave/releases/latest/download/conclave-t3.tgz install
```

It finds your T3 agents, adds Conclave to them, backs up each file it edits, and checks the result.

**2.** Open a T3 Code chat. In one that was already open, run "Restart agent session" from the command palette.

**3.** Type `/conclave` and what you want.

<details><summary>From source, updating, removing</summary>

```bash
git clone https://github.com/YaBoiPolygon/conclave.git && cd conclave
npm ci && npm run setup
```

Update: run the install command again. Remove: `~/.conclave/bin/conclave uninstall`, which takes back only what was added. `--purge` also deletes runs and preferences.
</details>

## How it works

```mermaid
flowchart LR
  A[Your request] --> B[You tick accounts<br/>and a mode] --> C[Draft]
  C --> D[Checks on<br/>your computer] --> E[Blind critic,<br/>another lab]
  E -->|approved| G[One answer]
  E -->|problems| F[Repair and<br/>check again] --> G
```

Your chat's agent only carries messages. Plans, model choices and checks are ordinary code in a local MCP server, so the same inputs give the same plan. Model work runs as T3 child tasks inside your chat, not as new threads in the sidebar. More: [architecture](docs/architecture.md).

<picture><source media="(prefers-color-scheme: dark)" srcset="docs/media/plan-dark.png"><img alt="Plan card with stages, models, reasons and expected usage" src="docs/media/plan-light.png" width="600"></picture>

<sub>Plan card, made-up accounts.</sub>

## Modes

| Mode | What happens | Child tasks |
|---|---|---|
| **Eco** | Draft, local checks, repair if one fails | 1 to 2 |
| **Balanced** | Adds a blind critic | 2 to 3 |
| **Max** | Plan, competing drafts, two judges, synthesis, audit. Asks first | 7 to 10 |
| **Auto** | Chooses from the request and your free room | |

It builds, fixes, reviews, researches, writes and does maths. Each has its own checks: [modes](docs/modes.md).

| Say | To |
|---|---|
| `/conclave plan: …` | See the plan without spending anything |
| `/conclave accounts` | See usage, or change what is remembered |
| `/conclave resume`, `cancel` | Continue or end a paused run |
| `/conclave history`, `doctor` | Past runs, or a setup check |

## Which accounts and models?

Any mix works, down to a single account. Models come from T3 Code at run time and are ranked with public benchmarks; no list is built in. A brand-new model works, marked "no benchmark data", and never outranks a measured one. More: [routing](docs/routing.md).

Two ways to spend:

- **Best model first** takes the highest expected quality.
- **Spread evenly** keeps your accounts at similar levels, but only among models that are nearly as good.

## Known limitation: usage numbers

T3 Code tells agents nothing about remaining usage.

- With **T3 Code 0.1.18 or newer**, Conclave reads its `t3 usage limits` command and shows *measured* numbers.
- With **older versions**, numbers are *estimated* from what Conclave itself ran. Your other chats are invisible to it.

Every card says which one you are looking at. [How it works, and how to set budgets](docs/usage.md).

## When a limit hits

<picture><source media="(prefers-color-scheme: dark)" srcset="docs/media/limit-dark.png"><img alt="Stop card: an account reached its limit, finished stages are saved" src="docs/media/limit-light.png" width="600"></picture>

<sub>Stop card, made-up accounts.</sub>

The run stops at a checkpoint and asks: switch account, re-plan, wait, finish with what is done, or cancel. "Wait" uses T3's scheduler and continues in the same chat. Only the interrupted stage runs again.

## Privacy and safety

- Accounts you did not tick are never used. If T3 reports a different account or model than asked, the run stops.
- Drafts are made in private copies. For an existing project you get a patch, and decide whether to apply it.
- Secret files such as `.env` stay out of those copies.
- No telemetry. Your request goes to the providers you ticked, through T3 Code.

Details, and what is *not* covered: [safety](docs/security.md).

## Does a council beat one good model?

<!-- bench:start -->
Not measured yet for 2.0. The method and tasks are fixed in advance: [evaluation](docs/evaluation.md).
<!-- bench:end -->

## Tested on

| | |
|---|---|
| Linux | Full test suite and install in CI; live runs in T3 Code |
| macOS | Full test suite and install in CI; not yet tried live |
| Windows | WSL2 should work. Without it there is no sandbox. Untested |

## FAQ

**Does it cost money?** It uses the plans you have. There is no fallback to paid APIs.

**How much does a run use?** Balanced takes 2 to 3 child tasks, each like one normal T3 task. The plan card shows a forecast.

**Can I use it without T3 Code?** No.

**Can the critic and the author be the same model?** Only if nothing comparable is left: Conclave accepts a critic up to 8 points weaker to get independence, not more. The card and the result say how independent the review was.

**Where are my files?** New things go into a new folder in the chat's project. Everything else is in `~/.conclave`.

## Troubleshooting

Run `~/.conclave/bin/conclave doctor`. It names the problem and the fix.

| Problem | Fix |
|---|---|
| The agent does not know `/conclave` | "Restart agent session" from the command palette |
| It stopped working after a T3 Code update | Run the install command again |
| "Generated code is not executed" | Install bubblewrap. On Ubuntu 24.04+, see [safety](docs/security.md#running-generated-code) |
| "Web pages are not checked" | `~/.conclave/bin/conclave browser install` |
| A child task waits for approval | Your T3 permission mode asks before file access. Approve it, or use a wider mode |

## More

[Architecture](docs/architecture.md) · [Protocol](docs/protocol.md) · [Routing](docs/routing.md) · [Pools and limits](docs/quotas.md) · [Usage](docs/usage.md) · [Modes](docs/modes.md) · [Safety](docs/security.md) · [Evaluation](docs/evaluation.md) · [Decisions](DECISIONS.md) · [Contributing](CONTRIBUTING.md)

MIT. Benchmark data belongs to its publishers: [notices](THIRD_PARTY_NOTICES.md).
