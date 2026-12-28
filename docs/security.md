# Safety and privacy

## Your accounts

- Only accounts you ticked are used. New T3 accounts are never added on their own, even with "Everywhere".
- Conclave never sees tokens or passwords. T3 Code runs every child task with its own sign-ins.
- There is no fallback to paid APIs.
- `~/.conclave/audit.jsonl` lists each approval, task, account, model and mismatch.

## Your files

- Makers work in private copies. Your folder, index, branches and stash do not change.
- `.env` files, private keys, `.npmrc`, `.netrc` and credential files are left out of the copies, tracked or not. Secrets that were ever committed stay in the project's Git history, which a child task can read. Remove them from the history if there are any.
- Changes that contain links or submodules are refused, because they could point outside the project.
- For an existing project you get a patch, and choose whether to apply it. New things go in a new folder with an unused name.

A child task is a normal T3 agent. It *can* read what T3 lets it read. The private folder is an instruction, not a wall. For a wall, use T3's restricted permission modes; children then ask you for approval.

## Running generated code

| System | Containment |
|---|---|
| Linux | bubblewrap: no network, home hidden, writes only in the workspace |
| macOS | `sandbox-exec`: no network, home unreadable, writes only in the workspace |
| Windows | None. Use WSL2, or those checks are skipped |

Conclave proves the sandbox works before using it. Without one, it does not run generated code, and the result says so, unless you set `"allowUncontained": true` under `settings` in `~/.conclave/preferences.json` yourself. The chat agent cannot set it. The same goes for a browser that cannot start its own sandbox.

On Ubuntu 24.04 and newer, AppArmor may block bubblewrap. `conclave doctor` then says the sandbox is not working. To allow only bubblewrap:

```bash
printf 'abi <abi/4.0>,\ninclude <tunables/global>\nprofile bwrap /usr/bin/bwrap flags=(unconfined) {\n  userns,\n}\n' | sudo tee /etc/apparmor.d/bwrap
sudo apparmor_parser -r /etc/apparmor.d/bwrap
```

Web pages open in a headless browser that can reach only the local test server.

## Text from models and the web

Child results are data. They are checked against strict schemas and size limits, and shown to other models inside fences as material. Paths outside the workspace are refused. When citations are checked, private addresses, odd ports and long query strings are refused, also after redirects.

A malicious web page or repository could still influence a child task, as with any agent. Review patches before you apply them.

## What leaves your machine

| What | Where |
|---|---|
| Your request and the files a stage needs | The providers of the accounts you ticked, through T3 Code |
| Requests for public benchmark data | The sites in [routing](routing.md#benchmark-data) |
| Requests for cited pages, research runs only | Those pages. Off: `checkCitations: false` |

No telemetry.

## Reporting a problem

See [SECURITY.md](../SECURITY.md).
