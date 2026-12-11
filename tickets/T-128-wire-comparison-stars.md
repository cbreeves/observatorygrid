---
id: T-128
title: Wire comparison-star refresh into the requests API
milestone: M17 Follow-ups and hardening
status: todo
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
- [ ] Comparison stars fetched on publish/edit and refreshed by the sweep.
- [ ] Tests; `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test
tools/ci.sh
```

## Follow-ups
-

## Progress log
