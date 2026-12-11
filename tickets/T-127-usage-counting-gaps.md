---
id: T-127
title: Usage counting: missing functions and pages
milestone: M17 Follow-ups and hardening
status: done
depends: []
size: S
model: sonnet
human_input: none
---
# T-127: Usage counting: missing functions and pages

## Goal
The Usage tab counts every function and every user-facing page.

## Background
Sources: T-115 #1, T-086 #1, T-110 #1, T-065 #1, T-076 #3. Read the full text of each source follow-up in that ticket's `## Follow-ups` section before starting.
- `UsageReadFunction`'s `FUNCTION_NAMES` (`infrastructure/api.yaml`) lacks `costs` and `costs-fetch`.
- `/help`, `/help/:id`, `/contact` and the remaining `/requests` pages (mine, new, edit, commitments) and `/requests/:id/responses` are not counted (`site/src/usage/beacon.ts`, `api/src/lib/usage-pages.ts`, `NOT_COUNTED` in `site/src/usage/beacon.test.tsx`). The human decided to count them all (2026-12-10); routes behind a flag are unreachable while it's off, so counting them now is harmless.

## Scope
1. Add the two functions to `FUNCTION_NAMES`.
2. Add the pages to the beacon routes and the API's page allow-list (patterns for `:id` routes, as `/responses/:id` already does); update the tests that list uncounted pages.

## Out of scope
- Anything not listed above: put it under Follow-ups.

## Acceptance criteria
- [x] Functions and pages counted; tests updated; `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test && npm --prefix site test -- --run
tools/ci.sh
```

## Follow-ups
-

## Progress log

- 2026-12-10: Added `costs` and `costs-fetch` to `UsageReadFunction`'s `FUNCTION_NAMES` (`infrastructure/api.yaml`). Added `/help`, `/help/:id`, `/contact`, `/requests/mine`, `/requests/new`, `/requests/:id/edit`, `/requests/:id/commitments` and `/requests/:id/responses` to `USAGE_PAGES` and `BEACON_ROUTES` (pattern only, no slug). `NOT_COUNTED` in `beacon.test.tsx` is now `/admin` and `/dev/ui`; `api/test/usage.test.ts` covers the new patterns. Verify: `npm --prefix api test`, `npm --prefix site test -- --run` (both run inside `tools/ci.sh`) and `tools/ci.sh` all pass (CI OK). No deviations.
