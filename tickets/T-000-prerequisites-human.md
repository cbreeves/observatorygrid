---
id: T-000
title: Install development prerequisites (human)
milestone: M0 Foundations
status: todo
depends: []
size: S
human_input: required
---
# T-000: Install development prerequisites (human)

## Goal
`tools/ci.sh` passes on this machine, so that tickets can be run headless.

## Background (found 2026-12-09 when the ticket tooling was added)
On this Linux machine `node`/`npm` are not installed (not on PATH, nor under nvm, fnm or volta), and the Claude Code CLI is available only as the VS Code extension's bundled binary, which the runner finds by itself. The `api/` and `site/` `node_modules/` were installed on macOS, so they hold the wrong native binaries (esbuild, rolldown, lightningcss); `tools/ci.sh` reinstalls them with `npm ci` on its first run.

## Scope
1. Install Node.js 24 or newer with npm, without sudo, for example with nvm:
   ```bash
   curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.3/install.sh | bash
   nvm install 24
   ```
2. Run `tools/ci.sh` and fix anything it reports as missing.
3. Optional: put `claude` on PATH (or set `CLAUDE_BIN`) if you want a specific CLI version for ticket runs.
4. Commit the ticket tooling if it isn't yet, then `tools/tickets/tickets.py set T-000 done`.

## Acceptance criteria
- [ ] `tools/ci.sh` prints `CI OK`.
- [ ] `tools/tickets/tickets.py status` lists this ticket as done.

## Verify
```bash
tools/ci.sh
tools/tickets/tickets.py status
```

## Follow-ups

## Progress log
