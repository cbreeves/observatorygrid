---
id: T-132
title: Commitment re-check: show what changed, and the chosen site in the commit dialog
milestone: M17 Follow-ups and hardening
status: done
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
- [x] Re-checks show what changed.
- [x] The dialog preview matches the stored summary.
- [x] Tests; `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test && npm --prefix site test -- --run
tools/ci.sh
```

## Follow-ups
- Commitments marked `needs-recheck` before this is deployed have no `recheckChanges`; My commitments falls back to the old "See what changed and re-check" link for them. No backfill is possible (old request versions are not kept).
- The request detail page (`RequestDetailPage.tsx`) could show the same change list next to the commitment; only My commitments shows it now (the scope).
- The researcher's commitments table could say which change a re-check is about; `sharedView` deliberately leaves the list out for now.

## Progress log

### 2026-12-10
- Earlier interrupted run had left no changes on the branch; the work was done from scratch.
- **What changed (scope 1).** New `shared/requests/changes.ts`: `diffRequest(before, after)` lists the changes to the material fields (targets by name, time, each constraint, location `path`/`region`, each requirement by key with `{ value, strength }`) as `{ field, key?, change: added|removed|changed, before?, after? }`. Values are the researcher's request content (already visible to observers); one is kept only when its JSON is ≤ 300 characters (`VALUE_LIMIT`), and at most 100 entries (`CHANGES_LIMIT`), so a commitment item stays small (a long window list or an occultation path is listed without values). `mergeChanges` folds a later edit into an earlier list (first before, last after; added-then-removed and changed-back drop out; field order). `requests.ts` `markRecheck` stores `recheckChanges` with `needs-recheck`; a commitment already `needs-recheck` keeps its `recheckSince` and gets the merged list (conditional on status and `updatedAt`, so a re-check settled meanwhile stays settled); the returned `recheck` count still counts only newly marked ones. `request-observers.ts`: `recheckChanges` is in the observer's own view (`mineView`, so My commitments and the detail), not in the researcher's `sharedView`; changing the commitment (settling) drops it, withdrawing REMOVEs it. `CommitmentsPage.tsx` lists the changes in words (`site/src/requests/changes.ts`, labels from `REQ_INFO` and `DARKNESS_LABELS`), with a link to re-check; without a list it shows the old text.
- **Commit dialog (scope 2).** `CommitDialog.tsx` `pairSummary(equipment, trainId, siteId)` computes the summary with `computeCapabilities(train, items, chosenSite)`, exactly what `checkedPair` stores, instead of the train's own-site summary from /equipment. `KeyNumbers` now also shows what the researcher's table shows (`trainText`): timing, limiting magnitude (site-dependent) and spectrograph.
- **Erasure and request delete (scope 3).** Both delete whole commitment items, so the new attribute goes with them; tests now carry `needs-recheck` commitments with `recheckChanges` through erasure (the erased researcher's request content is gone, another observer's re-check stays) and through deleting a draft.
- Docs: `docs/design/science-requests.md` §6 commit paragraph mentions the change list and the chosen-site summary.
- Tests: `shared/test/requests-changes.test.ts` (8), `api/test/requests.test.ts` (3 new + delete), `api/test/request-observers.test.ts` (list in My commitments, not shared, cleared on settle and withdraw), `api/test/erasure.test.ts`, `site/src/requests/requests.test.tsx` (dialog preview for a second, dark site matches `computeCapabilities` for that pair; My commitments change list).
- Verify: `npm --prefix api test` (911 pass, 0 fail) and `npm --prefix site test -- --run` (523 pass); `tools/ci.sh`: CI OK.
- Deviations: none. No AWS, no new dependencies, no template changes (the by-observer index projects ALL, so the new attribute is listed without changes).
