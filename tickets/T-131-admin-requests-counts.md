---
id: T-131
title: Admin requests view and commitment counts
milestone: M17 Follow-ups and hardening
status: todo
depends: []
size: M
model: sonnet
human_input: none
---
# T-131: Admin requests view and commitment counts

## Goal
Admins see who owns a request and how many commitments it has; researchers see counts in My requests without one call per request.

## Background
Sources: T-067 #1, T-065 #2, T-063 #2. The admin view (`requests.ts` `adminView`) adds only `ownerSub`, so the Requests tab shows a dash; `GET /api/requests/mine` has no counts. Read the full text of each source follow-up in that ticket's `## Follow-ups` section before starting.

## Scope
1. Add the owner's display name and the commitment count to the admin list (read-only lookups; IAM least privilege).
2. Return commitment counts from `GET /api/requests/mine` and use them in My requests.
3. If a stored count is used, keep it right under commitment changes, request delete and erasure, with tests; otherwise count on read and explain why in the log.

## Out of scope
- Anything not listed above: put it under Follow-ups.

## Acceptance criteria
- [ ] Names and counts shown; tests; `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test && npm --prefix site test -- --run
tools/ci.sh
```

## Follow-ups
-

## Progress log
