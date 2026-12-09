---
id: T-066
title: Observer UI: Find requests, match checklist, commit, My commitments
milestone: M9 Science requests
status: todo
depends: [T-064, T-058]
size: L
model: sonnet
human_input: none
---
# T-066: Observer UI: Find requests, match checklist, commit, My commitments

## Goal
Observers find requests they can do, understand exactly why others don't match (and fix their equipment data in one click), see researcher details when matched, and commit and deliver.

## Background
Design: `docs/design/science-requests.md` §2 (decisions), §5 (outcomes, reasons, fixes), §6, §7 (researcher popup rule). API from T-064; equipment edit screens from T-058 (fix links go there). Use the `site/src/ui` primitives.

## Scope
1. **Navigation:** left-nav **Find requests** → `/requests` and **My commitments** → `/requests/committed`, both `access: { feature: 'requests', permission: 'observer' }`.
2. **Find requests:** a `Toolbar` (science case, outcome, train, text); results grouped **Matches**, **Matches if you add or confirm…**, **Not possible**, each row with title, science case, windows (in the observer's time zone and UTC), priority, the matching trains, and the researcher's display name when matched.
3. **Request detail:** summary, targets, time, credit, data terms and delivery; a **checklist** per train–site pair (pass/fail/unknown icons with reasons); each unknown's **fix link** opens the exact equipment item, site or profile field in `/equipment` and returns here afterwards; **About the researcher** opens the popup (only when matched; from `GET /api/requests/{id}/researcher`).
4. **Commit dialog:** choose a matching train and site (and window if several), shows exactly what the researcher will see (display name, the train's key numbers, the location rounded to about 1°), credit and data terms to accept, then commit. Change and withdraw.
5. **My commitments:** list with status; **Mark delivered** with link and note; `needs-recheck` items show what changed.
6. **Tests:** grouping and ranking; unknown fix links point to the right item/field; researcher popup absent when not matched; commit dialog shows the shared fields and terms; commit refused state shows reasons; delivered flow.

## Out of scope
- Researcher UI (T-065).

## Acceptance criteria
- [ ] Scope 1–5 work with the tests in Scope 6; `lint:css` passes.
- [ ] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix site run lint:css
npm --prefix site test
tools/ci.sh
```

## Follow-ups
-

## Progress log
