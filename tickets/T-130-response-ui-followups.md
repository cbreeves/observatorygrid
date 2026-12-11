---
id: T-130
title: Response UI: observer usage, licence page link, admin re-run
milestone: M17 Follow-ups and hardening
status: todo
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
- [ ] All three done with tests; `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test && npm --prefix site test -- --run
tools/ci.sh
```

## Follow-ups
-

## Progress log
