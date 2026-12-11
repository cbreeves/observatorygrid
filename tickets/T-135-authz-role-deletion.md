---
id: T-135
title: Authorization: role-deletion marker checks and permission `uses` on erasure
milestone: M17 Follow-ups and hardening
status: todo
depends: []
size: M
model: opus
human_input: none
---
# T-135: Authorization: role-deletion marker checks and permission `uses` on erasure

## Goal
Role deletion can't race with grants or approvals, and erasure keeps the permission usage counters right.

## Background
Sources: T-052 #2, T-052 #3, T-052 #1. Read the full text of each source follow-up in that ticket's `## Follow-ups` section before starting.
- Researcher approval reads only `EXCL#` items, not the role's META `deleting` marker (`api/src/lib/researcher-review.ts`).
- PUT role permissions (`setRolePermissions` in `admin.ts`) has no ConditionCheck on the marker.
- Erasure doesn't decrement permission `uses`.

## Scope
1. Add the `deleting` marker ConditionCheck to role-permission writes and to researcher approval, with a clear 409; tests for the races.
2. Erasure decrements `uses` for the permissions it removes, or triggers the existing recount; least-privilege IAM for whatever it needs (rule 3), with failure-path tests (rule 3: authorization changes).
3. Update `docs/design/authorization.md`.

## Out of scope
- Anything not listed above: put it under Follow-ups.

## Acceptance criteria
- [ ] Marker checks enforced; `uses` stays right after erasure.
- [ ] Failure-path tests; `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test
tools/ci.sh
```

## Follow-ups
-

## Progress log
