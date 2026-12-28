# Run the benchmark yourself

It compares a Balanced council with four cheaper ways of using the same accounts, through T3 Code, on 20 fixed tasks. Method: [docs/evaluation.md](../docs/evaluation.md).

**It costs usage:** 4 to 6 child tasks per benchmark task. Try two tasks first.

1. Clone this repo, then `npm ci && npm run build`. Run `/conclave accounts` once in T3 Code, so that your accounts are known.
2. Plan it. This spends nothing and shows the forecast:

   ```bash
   npx tsx bench/run.ts new --accounts "Work-Claude,Personal-ChatGPT" --tasks cron,web-split
   ```

   Leave out `--tasks` for all 20. Add `--spread` to compare "Spread evenly".
3. In a T3 Code chat in this folder, say:

   > Run benchmark `<id>`. Repeat: `npx tsx bench/run.ts next <id> 4`; for each entry, call `delegate_task` with its `arguments` unchanged, then `npx tsx bench/run.ts report <id> <key> running`. When a child ends, report `completed`, or `failed "<its message>"`. Stop when `next` prints `[]`.
4. `npx tsx bench/run.ts results <id> bench/results/<date>` grades everything on your computer and writes the report.

`npx tsx bench/run.ts self-test` checks the graders against the reference solutions.
