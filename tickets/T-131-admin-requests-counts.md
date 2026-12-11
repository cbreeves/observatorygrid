---
id: T-131
title: Admin requests view and commitment counts
milestone: M17 Follow-ups and hardening
status: done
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
- [x] Names and counts shown; tests; `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test && npm --prefix site test -- --run
tools/ci.sh
```

## Follow-ups
-

## Progress log

### 2026-12-10 (sonnet)
The earlier run had left no changes; built from scratch.
- API: `commitmentCount` (held commitments, i.e. not withdrawn; consistent Query) and `displayNameOf` exported from `lib/request-observers.ts`. `GET /api/admin/requests` adds `ownerName` (omitted if the profile has no name; one profile Get per owner) and `commitments`; `GET /api/requests/mine` adds `commitments` per request (0 for drafts, no query). No IAM change: `RequestsRole` already has `ProfileRead` (GetItem) and Query on the requests table.
- Site: My requests uses `commitments` from the list (the per-request commitments calls are gone); the admin tab shows `ownerName`/`commitments` (type now requires `commitments`).
- Decision: counted on read, no stored count. A stored count would have to follow commit, change, withdraw, delete and both erasers, with a race on each; the lists are small (mine at most 20 requests; admin is published plus 30 days), and each count is one Query.
- Tests: two new in `api/test/requests.test.ts` (names, counts excluding withdrawn, one profile read per owner, drafts 0, other owners' requests excluded); site test asserts no per-request commitments calls.
- Verify: `npm --prefix api test` 890 pass; `npm --prefix site test -- --run` 521 pass; `tools/ci.sh` CI OK. Ran `npm ci` in shared/api/site (worktree had no node_modules).
