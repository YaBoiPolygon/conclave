# Vision

**The models you already pay for should check each other's work, inside the app where you already talk to them.**

People who use T3 Code often have two or three AI subscriptions. They use one at a time, trust the first answer, and find out which model was better afterwards. Conclave turns those accounts into a small council: one model drafts, a model from another lab looks for faults without knowing who wrote it, the computer runs the checks, and one answer comes back.

## What we hold to

1. **Your accounts, your choice.** Nothing runs on an account you did not tick. Conclave stops and asks before it switches.
2. **The program decides, the model carries messages.** Models, order, limits and stops come from tested code. The chat agent does one given action at a time.
3. **Evidence over opinion.** Routing uses dated public benchmarks. "Verified" needs a check that ran on this computer.
4. **Usage is scarce.** Show the cost before the start, use the fewest tasks that change the result, never lose finished work.
5. **Say what is not known.** T3 Code gives no usage numbers to tools, so ours are labelled as estimates. If the benchmark shows no gain, the README says so.

## What we will not build

- A separate app, dashboard or CLI for running councils. The chat is the interface.
- Paid API routes as a fallback.
- Fixed roles such as "lab A plans, lab B codes".
- A Max mode that calls everything.

## The open question

Several models are not always better than one model given the same effort. [The evaluation](docs/evaluation.md) compares the council with exactly that rival.
