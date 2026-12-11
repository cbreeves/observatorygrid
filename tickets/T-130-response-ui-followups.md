---
id: T-130
title: Response UI: observer usage, licence page link, admin re-run
milestone: M17 Follow-ups and hardening
status: done
depends: []
size: M
model: sonnet
human_input: none
---
# T-130: Response UI: observer usage, licence page link, admin re-run

## Goal
Close the open UI gaps on the response pages.

## Background
Sources: T-075 #2, T-076 #2, T-084 #1, T-082 #2. Read the full text of each source follow-up in that ticket's `## Follow-ups` section before starting.

## Scope
1. Show the observer's used storage against the 1 TB quota in the review step (the API returns `usedBytes`; tests).
2. Replace the inline licence `<details>` in `site/src/responses/LicenseRecord.tsx` with a link to `/legal/observation-license` (keep the recorded version and date).
3. An admin "Re-run analysis" button (permission `requests:moderate`) calling the existing re-run route, with an optional "re-analyze everything" that deletes the response's `ANALYSIS#` rows first (API change with tests, audited).

## Out of scope
- Anything not listed above: put it under Follow-ups.

## Acceptance criteria
- [x] All three done with tests; `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test && npm --prefix site test -- --run
tools/ci.sh
```

## Follow-ups
-

## Progress log

- 2026-12-10: Done.
  - API: `GET /api/responses/{id}` (observer view) now returns `observerUsedBytes` (the observer's QUOTA item `usedBytes`, 0 if none). `POST /api/responses/{id}/analysis/rerun` accepts an optional boolean `reanalyzeAll`: after the status change and audit entry (which records `reanalyzeAll: true`) the response's `ANALYSIS#` rows are deleted, then the execution starts. Non-boolean value → 400. Tests in `api/test/responses.test.ts`.
  - Site: Review shows "X of 1.0 TB in all your responses"; `LicenseRecord` links to `/legal/observation-license` (version and date kept; `<details>` removed); admin `ResponsesPanel` has "Re-run analysis" (reason required, "Re-analyze everything" checkbox) for `analysis-failed`/`submitted` responses. Tests updated/added.
  - Verify: `npm --prefix api test` (882 pass), `npm --prefix site test -- --run` (521 pass), `tools/ci.sh` CI OK.
  - Deviation: the ticket said the API already returns `usedBytes`; it did not for the observer's total, so it was added. Re-run button lives in the admin responses panel (the analysis tables aren't shown to admins).
