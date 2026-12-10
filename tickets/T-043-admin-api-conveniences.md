---
id: T-043
title: Admin API: role member counts and audit names in one call
milestone: M7 Follow-ups
status: done
depends: [T-038]
size: S
model: sonnet
human_input: none
---
# T-043: Admin API: role member counts and audit names in one call

## Goal
The Roles tab knows up front which roles have members, and the Audit tab gets names without one request per person.

## Background
T-008 follow-ups. Today the UI learns a role has members only from the server's `has_members` refusal, and the Audit tab calls `GET /api/admin/users/{sub}` (several Cognito calls each) for every distinct person.

## Scope
1. `GET /api/admin/roles`: each role gains `memberCount` (Cognito `ListUsersInGroup`, paginated). The Roles tab disables Delete for roles with members, with the reason, before anyone clicks.
2. `GET /api/admin/audit`: return a `people` map (`sub` → `{ name, email }`, or `null` for unknown/deleted, and nothing for `deleted-user-…` pseudonyms) for every actor and target in the page; the Audit tab uses it and stops per-person lookups.
3. Tests: counts across pages of members; the `people` map includes each sub once, marks deleted users, and never looks up pseudonyms; the UI makes no `/users/{sub}` calls for the audit page.

## Out of scope
- Other admin changes.

## Acceptance criteria
- [x] Roles carry member counts; the audit page needs one request (tests).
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

### 2026-12-09
- `GET /api/admin/roles` now returns `memberCount` per role (paginated `ListUsersInGroup`). Roles tab shows the count and disables Delete with the reason up front.
- `GET /api/admin/audit` now returns `people` (sub -> `{name,email}` or `null`; pseudonyms and nothing else omitted; one lookup per distinct sub; non-sub values are `null` without a lookup). Audit tab uses it and no longer calls `/users/{sub}`.
- Tests: API (paged counts, people map, no pseudonym lookups) and site (no `/users/` calls, Delete disabled for roles with members).
- Verify: `npm --prefix api test` (376 pass), `npm --prefix site test` (171 pass), `tools/ci.sh` OK.
- No deviations. The `has_members` fallback in the UI is kept as a safety net.
