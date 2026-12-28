# Contributing

```bash
git clone https://github.com/YaBoiPolygon/conclave.git
cd conclave
npm ci
npm run build
npm test
```

Node 22.12 or newer. Tests need no accounts and spend nothing. Browser tests need any Chromium, sandbox tests need bubblewrap on Linux; both are skipped if missing.

| Command | Does |
|---|---|
| `npm run setup` | Builds and installs your working copy into T3 Code |
| `npm run lint`, `npm run typecheck` | Style and types |
| `npm run secret-scan` | Fails on tokens, home paths, account IDs, and your own T3 account names |
| `npx tsx scripts/demo.ts <folder>` | Renders the cards with made-up accounts |
| `npx tsx scripts/shoot.ts <in> <out>` | Screenshots them at 728 and 360 px, light and dark |

## Ground rules

- No account, model, provider or personal path in the code. Everything comes from T3 at run time.
- No call to a provider. Model work happens in T3 child tasks.
- An estimate is labelled as an estimate.
- Fixtures and screenshots use made-up accounts, such as "Work-Claude".
- A change to actions or tools updates [docs/protocol.md](docs/protocol.md) and the fake-host tests.
- Lasting decisions go into [DECISIONS.md](DECISIONS.md).

Good first changes: a limit message that is not recognised (`limits.ts`), or pools for another T3 agent (`pools.ts`). Both need only one entry and one test.

Commits follow [Conventional Commits](https://www.conventionalcommits.org).
