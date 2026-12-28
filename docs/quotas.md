# Pools and limits

A **pool** is one thing that runs out. An account can have more than one.

## What Conclave assumes

Checked on 2026-12-28 against T3 Code's own source. Hints only: an agent that is not listed gets one pool per account, and works the same.

| T3 agent | Pools | Windows |
|---|---|---|
| Claude | one per account | 5-hour and weekly |
| Codex | one per account | 5-hour and weekly |
| Antigravity | Gemini models; partner models | 5-hour and weekly, each pool |
| Anything else | one per account | treated as 5-hour and weekly until a real limit says otherwise |

The table is `POOL_PROFILES` in [`pools.ts`](../packages/core/src/council/pools.ts). To add an agent, add one entry and its limit wording to `limits.ts`, with a test.

Plan sizes are not in the table. They change, and T3 does not report them. If one of your accounts is a bigger plan, set `planSize`, for example `{"<account id>": 5}`, with `conclave_preferences`.

## Recognising a limit

Only a **failed** child task can be a limit. A finished essay about rate limits is not one.

| Kind | Example | Effect |
|---|---|---|
| Quota used up | `You've hit your weekly limit · resets 5:20pm (Europe/Berlin)` | Pool rests until the reset |
| Rate limited, overloaded | `429 too many requests`, `529 overloaded` | One retry, then the pool rests |
| Sign-in | `Please run /login` | Stop, and say what to do in T3 |
| Model gone | `model … is not available` | That model is skipped for this run |
| Unknown | anything else | One retry. Never called a limit |

Wording comes from T3 Code's adapters and tests, and each pattern has a test. Messages change. If one is missed, please open an issue with the text and without your account name.

## Reset times

`resets 5:20pm (Europe/Berlin)`, `try again at Nov 11th, 2026 3:37 PM`, `in 2h 5m` and ISO times are understood, across time zones and daylight saving. T3's summary of a failed task can leave the time out, so the child's own last message is read too. With no time given, a pool rests 30 minutes, then 1, 2 and 5 hours if it keeps failing. A resting pool is never probed.
