# Usage

Every number Conclave shows is labelled **measured** or **estimated**. The two are never mixed up.

## Known limitation

T3 Code's tools do not tell an agent how much of an account is left.

- **T3 Code 0.1.18 and newer** has a documented, read-only command, `t3 usage limits`. Conclave uses it, and those numbers are *measured*. They are as fresh as T3's own last check, which the card states.
- **Older versions** have no such command, so everything is *estimated*.

Conclave checks the version first. It does not read T3's database, caches, chats or tokens, and does not ask providers itself. To turn measuring off, set `usageSource` to `estimate`.

Our proposal to T3 Code: [an API for this](upstream/t3-usage-api-request.md).

## How the estimate works

- One **unit** is about one medium-effort child task on a full-size model. Effort, role and model size scale it, and the real duration corrects it by 0.4× to 2.5×.
- A new account starts with a round guess: 40 units per 5 hours, 250 per week.
- When a pool really hits its limit, the units spent in that window become its capacity. From then on the estimate says *learned*.

What it cannot see: your own chats, other machines, and other tools on the same account. An estimate is a lower bound on what you used. Treat it as a hint for sharing work out, not as a meter.

## Budgets you control

| Setting | Default | Meaning |
|---|---|---|
| `maxChildTasks` | 14 | Most child tasks in one run, retries included |
| `maxEffort` | `xhigh` | Highest reasoning effort |
| `maxPoolShare` | 0.95 | A pool this full is not used |
| `confirmPlan` | `max` | Ask before spending: `never`, `max`, `always` |
| `hotSpares` | none | Accounts that may take over the same model without asking |

Change them in any T3 chat: "set Conclave's maximum to 6 child tasks".

## Spending strategy

- **Best model first** picks the highest expected quality and stops to ask when a limit hits.
- **Spread evenly** lowers the fullest pool first, but only among models within a small margin of the best: 4 points in Eco, 2.5 in Balanced, 1.5 in Max. If every close choice is on one account, the work stays there.

Both use the emptier of two accounts that offer the same model.
