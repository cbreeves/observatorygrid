---
id: T-138
title: Equipment UX: confirmation dialogs and fix-link focus
milestone: M17 Follow-ups and hardening
status: todo
depends: []
size: S
model: sonnet
human_input: none
---
# T-138: Equipment UX: confirmation dialogs and fix-link focus

## Goal
Equipment uses the Dialog primitive for deletes, and "Fix" links land on the field to fix.

## Background
Sources: T-058 #2, T-066 #2. Read the full text of each source follow-up in that ticket's `## Follow-ups` section before starting.

## Scope
1. Replace `window.confirm` deletes in SitesTab, InventoryTab and TrainsTab with the Dialog primitive (focus trapped and returned; keyboard tests).
2. Equipment forms focus the `field` named by a match checklist's fix link.

## Out of scope
- Anything not listed above: put it under Follow-ups.

## Acceptance criteria
- [ ] Both done with keyboard and axe tests; `tools/ci.sh` passes.

## Verify
```bash
npm --prefix site test -- --run
tools/ci.sh
```

## Follow-ups
-

## Progress log
