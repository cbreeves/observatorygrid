---
id: T-066
title: Observer UI: Find requests, match checklist, commit, My commitments
milestone: M9 Science requests
status: done
depends: [T-064, T-058]
size: L
model: sonnet
human_input: none
---
# T-066: Observer UI: Find requests, match checklist, commit, My commitments

## Goal
Observers find requests they can do, understand exactly why others don't match (and fix their equipment data in one click), see researcher details when matched, and commit.

## Background
Design: `docs/design/science-requests.md` §2 (decisions), §5 (outcomes, reasons, fixes), §6, §7 (researcher popup rule). API from T-064; equipment edit screens from T-058 (fix links go there). Use the `site/src/ui` primitives.

## Scope
1. **Navigation:** left-nav **Find requests** → `/requests` and **My commitments** → `/requests/committed`, both `access: { feature: 'requests', permission: 'observer' }`.
2. **Find requests:** a `Toolbar` (science case, outcome, train, text); results grouped **Matches**, **Matches if you add or confirm…**, **Not possible**, each row with title, science case, windows (in the observer's time zone and UTC), priority, the matching trains, and the researcher's display name when matched.
3. **Request detail:** summary, targets, time, credit, external report destination and format notes, and a line that submitted imagery is covered by the Observation License (the license step itself is T-075); a **checklist** per train–site pair (pass/fail/unknown icons with reasons); each unknown's **fix link** opens the exact equipment item, site or profile field in `/equipment` and returns here afterwards; **About the researcher** opens the popup (only when matched; from `GET /api/requests/{id}/researcher`).
4. **Commit dialog:** choose a matching train and site (and window if several), shows exactly what the researcher will see (display name, the train's key numbers, the location rounded to about 1°), the credit policy, a note that committing licenses no data, then commit. Change and withdraw.
5. **My commitments:** list with status (no "mark delivered": responding is T-075); `needs-recheck` items show what changed.
6. **Tests:** grouping and ranking; unknown fix links point to the right item/field; researcher popup absent when not matched; commit dialog shows the shared fields and terms; commit refused state shows reasons.

## Out of scope
- Researcher UI (T-065).

## Acceptance criteria
- [x] Scope 1–5 work with the tests in Scope 6; `lint:css` passes.
- [x] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix site run lint:css
npm --prefix site test
tools/ci.sh
```

## Follow-ups
- The API gives `needs-recheck` commitments only a `changedAt` time, not a diff: the UI shows when the request changed and the current checklist. A "what changed" summary needs the API to store the changed fields.
- Fix links open the right tab, item, site or profile, but do not scroll to or focus the exact `field`. The equipment forms could take the `field` parameter.
- The commit dialog's key numbers come from the train's summary as /equipment computes it (for the train's own site); the API stores the summary for the chosen site.

## Progress log
- 2026-12-10: Built from scratch (the earlier interrupted run left nothing on the branch). New `site/src/requests/`: Find requests (`RequestsPage`: toolbar filters, groups Matches / Matches if… / Not possible in API rank order, windows in local time and UTC), request detail (`RequestDetailPage`: summary, targets, time, credit, external report, format notes, Observation License line, researcher popup only when matched via `ResearcherDialog` reusing `ObserverPreview`), per-pair `Checklist` with icons, reasons and fix links, `CommitDialog` (train, site, window; shows display name, key numbers, location rounded to 1°, credit, no data licensed; refusal reasons from the 409; change via PUT; withdraw with confirmation), My commitments (`CommitmentsPage`, status, needs-recheck notice, no delivery action). Left-nav items `find-requests` and `my-commitments` (requests flag, observer), routes in `App.tsx`, usage-page allow-lists (site `beacon.ts`, `api/src/lib/usage-pages.ts`). `/equipment` reads `?edit=item|site|train|profile|add&id&kind&field&return` to open the fix target and shows a back link (return path restricted to `/requests…`).
  Tests: `site/src/requests/requests.test.tsx` (nav access, fix links, grouping/ranking, popup absent unless matched, commit dialog fields and terms, refused commit reasons, withdraw, My commitments) and two in `EquipmentPage.test.tsx`. Verify: `npm --prefix site run lint:css` ok, `npm --prefix site test` 334 passed, `tools/ci.sh` CI OK. No deviations; nothing needed from the human.
