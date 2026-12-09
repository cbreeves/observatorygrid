---
id: T-050
title: Admin changes are audited or undone
milestone: M7 Follow-ups
status: todo
depends: []
size: M
model: opus
human_input: none
---
# T-050: Admin changes are audited or undone

## Goal
No admin change takes effect without an audit entry. When a change applied in Cognito can't be audited, it's retried and, if that still fails, undone.

## Background
T-006 follow-up; decided 2026-12-09 ("retry audit, then roll back"). Some admin actions change Cognito first, then write the audit entry (plus `tokensValidAfter` and the version bump) in one DynamoDB transaction. If that write fails, the request returns 500 and the change has no audit entry. The audit log is meant to be complete and permanent (`docs/design/authorization.md` §11).

## Scope
1. List every admin and review action that changes Cognito before its audited write: user roles set, role create/delete, researcher approval (`researcher-review.ts`), sign-out and revoke, and any other. Put the list in the log.
2. For each: retry the audited transaction (bounded, with backoff, for example 3 attempts over about 2 s). If it still fails, apply the inverse Cognito change (re-add removed groups, remove added ones, delete a created group, re-create a deleted empty group), then return 500 `not_applied` saying nothing changed. If the inverse itself fails, log an error with what's left (no personal data beyond the `sub`) and return 500 `partially_applied` naming the manual fix. For researcher approval, follow the existing `conflict_role_added` pattern.
3. Where a change can't be undone (for example a global sign-out already happened), write the audit entry **first**, marked `pending`, then complete it, so the log never misses it. Say which actions use which pattern.
4. Tests for each action: the audit write fails once then succeeds (one entry); fails every time (Cognito restored, `not_applied`); the inverse fails (`partially_applied`, logged). Failure-path tests are required (CLAUDE.md rule 3).
5. `docs/design/authorization.md`: a short section on this rule.

## Out of scope
- Changing what is audited or the audit format (beyond a `pending` marker if Scope 3 needs it).

## Acceptance criteria
- [ ] Every action from Scope 1 either writes its audit entry or leaves Cognito unchanged (tests for each failure path); the design doc has the rule.
- [ ] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test
tools/ci.sh
```

## Follow-ups
-

## Progress log
