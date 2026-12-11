---
id: T-128
title: Wire comparison-star refresh into the requests API
milestone: M17 Follow-ups and hardening
status: done
depends: [T-104]
size: M
model: opus
human_input: none
---
# T-128: Wire comparison-star refresh into the requests API

## Goal
Publishing or editing a photometry request fetches its AAVSO VSP comparison stars, and the daily sweep refreshes them, as designed.

## Background
Sources: T-102 #1, T-104 #4. `api/src/lib/comparison-stars.ts` (T-102) implements the fetch, storage and refresh, but nothing calls `refreshComparisons`. VSP is accepted provisionally (CLAUDE.md rule 1; T-119). Design: `docs/design/photometry.md` §2 decision 3. Read the full text of each source follow-up in that ticket's `## Follow-ups` section before starting.

## Scope
1. Call it from the requests handler on publish and on edit while published, and from the daily expiry sweep, within the time budget the design states; a failure never blocks publishing.
2. Check the requests function's role and the template allow the outbound call (it runs outside the VPC) and the `COMP#` writes; any IAM change is least privilege (rule 3).
3. Tests with a stubbed VSP: publish, edit (moved and removed targets), sweep retry and refresh, failure.

## Out of scope
- Anything not listed above: put it under Follow-ups.

## Acceptance criteria
- [x] Comparison stars fetched on publish/edit and refreshed by the sweep.
- [x] Tests; `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test
tools/ci.sh
```

## Follow-ups
- The analysis task's role still needs `dynamodb:Query` on `RequestsTable` (`LeadingKeys` `REQ#*`) to read the `COMP#` items, and the analysis must call `usableComparisons` (existing T-102 follow-up; now that items are written it matters).
- Comparison stars for Custom photometry requests (`needsComparisonStars` covers transit and variable only; existing T-104 follow-up).
- Closing, cancelling or expiring a request keeps its `COMP#` items (late responses may still be analysed); only deleting a draft removes them. A retention rule for them could be decided with the responses' retention.
- The admin unpublish (back to draft) and a later re-publish refresh them again on publish; a draft's stale items are harmless (the analysis reads only `usableComparisons`).

## Progress log
- 2026-12-10: Started from a clean branch (the interrupted earlier run had left no changes). Wired `refreshComparisons` into `api/src/handlers/requests.ts`:
  - publish and edit-while-published call it with a deadline of `requestBudgetMs` (5 s) from the call; the META write happens first, and any error from the refresh (DynamoDB) is caught and logged by name only, so it never fails the publish or edit. Source failures are stored as `failed` by the library, as before.
  - the daily sweep (`sweepExpired`), after expiry and response retention, refreshes the requests still published with `sweep = true` and one deadline of `sweepBudgetMs` (20 s) from the sweep's start (Lambda timeout 30 s); requests not reached are counted as `skipped` and picked up by the next run. `SweepResult.comparisons` reports fetched/failed/removed/deferred/skipped and goes into the sweep's log line.
  - `RequestsDeps.fetcher` (optional; production `fetch`). Unset → nothing is fetched (existing tests unchanged). Also gated on `usableComparisonSources()` so T-119 can switch VSP off in `shared/photometry/comparison-sources.ts` alone.
  - IAM/template (scope 2): checked. `RequestsFunction` has no `VpcConfig`, so the outbound HTTPS call needs nothing; `RequestsRole` already allows Query/Put/Delete on `RequestsTable` with `LeadingKeys` `REQ#*`, which covers `COMP#` items. No IAM change; only the role's comment now names the `COMP#` items and the outbound call. `deleteChildren` (deleting a draft) already removes `COMP#` items.
  - Comments updated: the "NOT WIRED IN" header in `api/src/lib/comparison-stars.ts`, the RequestsTable layout in `requests.ts`, and `docs/design/photometry.md` §2 decision 3 ("not wired in yet" → wired by T-128).
  - Tests: `api/test/requests-comparisons.test.ts` (16) with a stubbed VSP: publish (items, URLs, no fetch for drafts/non-photometry/no fetcher, VSP failure, DynamoDB failure, request budget), edit (moved and removed target, unchanged targets, science case without photometry, failure), sweep (retry and fill-in, attempts limit, refresh of old sequences keeping a good one on failure, expired requests left alone, sweep budget and skipped requests, a DynamoDB error in one request doesn't stop the sweep).
  - Verify: `npm --prefix api test` → 896 pass, 0 fail; `tools/ci.sh` → CI OK.
