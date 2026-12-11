---
id: T-132
title: Commitment re-check: show what changed, and the chosen site in the commit dialog
milestone: M17 Follow-ups and hardening
status: todo
depends: []
size: M
model: opus
human_input: none
---
# T-132: Commitment re-check: show what changed, and the chosen site in the commit dialog

## Goal
An observer whose commitment needs a re-check can see what the researcher changed, and the commit dialog previews exactly what will be stored.

## Background
Sources: T-066 #1, T-066 #3. No changed fields are stored for `needs-recheck` (the UI only links "See what changed"), and `CommitDialog.tsx` previews the train's own-site summary while the API stores the chosen site's. Read the full text of each source follow-up in that ticket's `## Follow-ups` section before starting.

## Scope
1. When an edit marks commitments `needs-recheck`, store the changed requirement keys (and old/new values where safe to show) on the commitment; show them in My commitments.
2. The commit dialog previews the summary for the chosen train and site pair, matching what the API stores; test it.
3. Erasure and request delete handle the new attributes; tests.

## Out of scope
- Anything not listed above: put it under Follow-ups.

## Acceptance criteria
- [ ] Re-checks show what changed.
- [ ] The dialog preview matches the stored summary.
- [ ] Tests; `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test && npm --prefix site test -- --run
tools/ci.sh
```

## Follow-ups
-

## Progress log
