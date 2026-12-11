---
id: T-125
title: Inspection robustness: Glacier copy events, a re-inspect action, zips with prepended data
milestone: M17 Follow-ups and hardening
status: todo
depends: []
size: M
model: opus
human_input: none
---
# T-125: Inspection robustness: Glacier copy events, a re-inspect action, zips with prepended data

## Goal
Inspection ignores the archive's own copies, failed inspections can be retried, and self-extracting zips are read correctly.

## Background
Sources: T-083 #1, T-074 #1, T-070 #1. Read the full text of each source follow-up in that ticket's `## Follow-ups` section before starting.
- The archive's in-place copy to Glacier IR fires `ObjectCreated` events that re-trigger zip inspection (`api/src/handlers/observation-inspect.ts` has no event-name or status filter).
- A file whose inspection fails after Lambda's two retries (an AWS error, not bad bytes) stays uninspected and, for a zip, blocks submit.
- `shared/responses/zip.ts` reports zips with prepended data (self-extracting archives) as corrupt ("directory lies outside the file").

## Scope
1. Inspection ignores `ObjectCreated:Copy` events and objects of responses already `archived` (or otherwise past inspection); tests for both.
2. A "Check again" action for the observer on a file whose inspection failed: an API route that re-invokes inspection for that file (rate-limited, owner only), and a button in the response UI. Tests, including the authorization failure paths.
3. Zip reader: re-base offsets when the central directory sits after prepended data (compute the shift from the end-of-central-directory record), with a test zip built in the test.
4. Update `docs/design/request-responses.md` §6.

## Out of scope
- Anything not listed above: put it under Follow-ups.

## Acceptance criteria
- [ ] Archive copies don't re-trigger inspection.
- [ ] A failed inspection can be retried from the UI.
- [ ] Self-extracting zips are read.
- [ ] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test && npm --prefix site test -- --run
tools/ci.sh
```

## Follow-ups
-

## Progress log
