---
id: T-040
title: Review the compact UI (human)
milestone: M6 UI density
status: todo
depends: [T-037, T-038, T-039]
size: S
human_input: required
---
# T-040: Review the compact UI (human)

## Goal
You have checked the reworked UI against `docs/design/ui.md` and the 2026-12-09 review notes, and either accepted it or listed what to change.

## Background
Design: `docs/design/ui.md`. Run locally (`npm --prefix site run dev`, or the local infra from T-035 for signed-in screens) or deploy with `python3 infrastructure/deploy.py site`.

## Scope
1. Open `/dev/ui` (dev server) and check each primitive looks right.
2. Check:
   - [ ] The header shows "Blog" and "Admin" with space between.
   - [ ] The researcher application form: one row per field, 👁 inline after the label, label-left.
   - [ ] Admin tabs: the same gap between groups everywhere; each "Review … changes…" button sits in the group it changes.
   - [ ] Overall density feels like Clarity's compact screens: nothing needs a second look to find its group.
   - [ ] Blog and legal pages are a touch more compact and still comfortable to read.
   - [ ] Dialogs, tables and tabs are consistent across the admin tabs.
3. Record the results below; list changes as Follow-ups (new tickets), then `tools/tickets/tickets.py set T-040 done`.

## Out of scope
- Changing the design; record proposals as Follow-ups.

## Acceptance criteria
- [ ] All checks above pass, or the changes needed are recorded as Follow-ups.

## Verify
```bash
# visual review; no commands
```

## Follow-ups
-

## Progress log
