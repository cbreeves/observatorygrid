---
id: T-046
title: Usage counts and Lambda metrics cover the researcher feature
milestone: M7 Follow-ups
status: done
depends: []
size: S
model: sonnet
human_input: none
---
# T-046: Usage counts and Lambda metrics cover the researcher feature

## Goal
The Usage tab shows Lambda metrics for the researcher function and counts views of `/researcher`.

## Background
Follow-ups from T-017, T-018 and T-021. `UsageReadFunction`'s `FUNCTION_NAMES` in `infrastructure/api.yaml` lists auth, authorizer, profile, admin and usage-collect, but not `ResearcherFunction`. `/researcher` is not in the page allow-lists (`api/src/lib/usage-pages.ts`, `BEACON_ROUTES` in `site/src/usage/beacon.ts`), so it is exempt from counting like `/admin`.

## Scope
1. Add `"researcher":"${ResearcherFunction}"` to `FUNCTION_NAMES`. Its IAM already reads metrics on `*` (the approved exception, `usage-counting.md` §4.1): no policy change.
2. Add `/researcher` to `USAGE_PAGES` and `BEACON_ROUTES` (the route pattern only; no slug). Admins are still never counted, and counting still needs the `usage-counting` flag.
3. Update the tests that pin these lists (`beacon.test.tsx` `NOT_COUNTED`, `usage-pages` tests, and any template test on `FUNCTION_NAMES`).
4. `usage-counting.md`: if it lists the counted pages or functions, add these.

## Out of scope
- Counting any other new pages.

## Acceptance criteria
- [x] The Lambda section lists `researcher`; `/researcher` views are counted (tests).
- [x] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test
npm --prefix site test
tools/ci.sh
```

## Follow-ups
-

## Progress log

- 2026-12-09: Added `researcher` to `FUNCTION_NAMES` (api.yaml; no IAM change), `/researcher` to `USAGE_PAGES` and `BEACON_ROUTES`; removed it from `NOT_COUNTED` in `beacon.test.tsx`; added tests (beacon `/researcher` view, `pageParts('/researcher')`, `FUNCTION_NAMES` researcher in `test_local_generate.py`); `usage-counting.md` function list updated. Admins and the `usage-counting` flag behave as before. Verify: `npm --prefix api test` (338 pass), `npm --prefix site test` (142 pass), `tools/ci.sh` OK. No deviations.
