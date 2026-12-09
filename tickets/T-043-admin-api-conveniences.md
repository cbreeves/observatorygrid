---
id: T-043
title: Admin API: role member counts and audit names in one call
milestone: M7 Follow-ups
status: todo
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
- [ ] Roles carry member counts; the audit page needs one request (tests).
- [ ] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test
npm --prefix site test
tools/ci.sh
```

## Follow-ups
-

## Progress log
