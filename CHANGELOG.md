# Changelog

This project follows [semantic versioning](https://semver.org). The run protocol and the stored data have their own version numbers.

## [2.0.0] - unreleased

Conclave now works inside T3 Code, with the accounts that are signed in there.

### Added
- `/conclave` in any T3 Code chat: pick accounts and thoroughness, see the plan, get one final answer with a verification card.
- An MCP server that owns every decision and gives the chat agent one exact action at a time.
- Account permissions per run, project or always. A task that ran on a different account or model stops the run.
- Modes Eco, Balanced, Max, Auto and Plan only, and a switch to spread work over accounts.
- Limit handling: finished work is kept, and you choose to switch, wait, continue with less, or stop.
- Local checks for code, web pages, exact answers and documents, in a sandbox on Linux and macOS.
- One-command install with a backup, `conclave doctor`, and an uninstall that restores your settings.
- A benchmark with 20 tasks and hidden tests that runs through T3 Code.

### Removed
- The web dashboard, the provider CLI adapters and the paid API adapters.
- `conclave run`. Runs start from the chat.

### Upgrading from 0.x
`conclave install` moves old data to `~/.conclave/legacy-v1`. It is not read again and can be deleted.

## [0.1.0] - 2026-12-25

First version: provider CLIs, a local dashboard and the benchmark radar.
