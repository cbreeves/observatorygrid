---
id: T-050
title: Admin changes are audited or undone
milestone: M7 Follow-ups
status: done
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
- [x] Every action from Scope 1 either writes its audit entry or leaves Cognito unchanged (tests for each failure path); the design doc has the rule.
- [x] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test
tools/ci.sh
```

## Follow-ups
- **Deploy needed (human):** `infrastructure/api.yaml` gives `ResearcherRole` `cognito-idp:AdminRemoveUserFromGroup` (on the user pool only) so a failed approval can remove the role again. Until the api stack is deployed, that undo fails with AccessDenied and the reviewer gets `partially_applied` / `conflict_role_added` naming the manual fix, which is no worse than before. Fold it into the next deploy ticket.
- Retries are not idempotent: if a TransactWriteItems call fails ambiguously (a timeout after DynamoDB applied it), the retry writes a second audit entry (admin) or loses its condition and reports 409 `conflict` although the approval stood (researcher). Passing a `ClientRequestToken` that stays the same across retries (with the audit `sk` fixed before the first attempt) would make retries exact.
- The admin UI (`site/`) shows the new 500 codes (`not_applied`, `partially_applied`) as generic errors. It could show their messages as written, and show `status` (`pending`/`failed`) on audit entries.

## Progress log
- 2026-12-09: Done.
  - **Scope 1, actions that touch Cognito** (admin.ts, researcher-review.ts):
    - `role.create` (CreateGroup, then audit)
    - `role.describe` (UpdateGroup, then audit; not named in the ticket, found while listing)
    - `role.delete` (audit together with the grant deletions, then DeleteGroup: already audit-first and fail-closed, unchanged)
    - `user.roles.set` (AdminAdd/RemoveUserFromGroup, then audit with tokensValidAfter)
    - `user.signout` (AdminUserGlobalSignOut and session deletion, then audit with tokensValidAfter)
    - `researcher.approve` (AdminAddUserToGroup, then a separate tokensValidAfter UpdateItem, then the audited decision; the tokensValidAfter write was a second unaudited gap)
    - `user.revoke` touches only DynamoDB (one audited transaction). Account erasure (`erasure.ts`: GlobalSignOut and AdminDeleteUser) is the user's own action, not an admin one, and stays out of scope.
  - **Scope 2/3:** new `api/src/lib/audit-guard.ts`: `retried` (3 attempts, waits of 500 ms and 1500 ms), `auditOrUndo` (500 `not_applied` after a successful undo; error log plus 500 `partially_applied` naming the manual fix if the undo fails), `undoAll` (tries every inverse step and names the ones that failed).
    - Change-then-audit-or-undo: role.create (inverse DeleteGroup), role.describe (inverse: previous description), user.roles.set (remove the groups that were added, then add back the removed ones), researcher.approve (remove `researcher` only if this approval added it and the application isn't approved anyway). Approval now reads the applicant's groups before adding the role.
    - Researcher approval, following the `conflict_role_added` pattern: a lost race now removes the role again and returns plain 409 `conflict`; `conflict_role_added` is returned only if that removal fails.
    - Audit-first (pending): user.signout. `AuthzStore.writeWithAudit` takes `pending: true` (stores `status: "pending"`) and returns the entry key. The new `AuthzStore.completeAudit(key, 'done'|'failed', items)` sets the status (conditional on `pending`) together with tokensValidAfter. The admin audit API returns `status` when it is set.
    - `AdminDeps` and `ReviewDeps` take a `wait` (setTimeout in production), so tests record the backoff instead of sleeping.
  - **Scope 4, tests:** admin.test.ts has, for role.create, role.describe and user.roles.set: fails once, then succeeds (one entry, one wait); always fails (Cognito restored, `not_applied`); undo fails (`partially_applied`, logged without email or username). For user.signout: pending entry fails once; pending entry always fails (nobody signed out); completion fails (entry stays pending, `partially_applied`); Cognito failure (entry `failed`). researcher-review.test.ts has: decision write fails once; always fails; tokensValidAfter always fails; role removal fails (`partially_applied`, logged with the sub only); applicant already held the role (kept); lost race (role removed, `conflict`) and lost race with failed removal (`conflict_role_added`). New audit-guard.test.ts covers the helper, and authz.test.ts covers the pending marker and completeAudit.
  - **Existing tests changed because the behaviour changed (no checks loosened):**
    - signout success: now two transactions; the entry is asserted `done`, version +2.
    - signout Cognito failure: one entry with status `failed` instead of none.
    - The approval order test finds AdminAddUserToGroup by name, because AdminListGroupsForUser now comes first.
    - The lost-race test expects the role to be removed and `conflict`; the old `conflict_role_added` expectation moved to a new test where the removal fails.
    - The admin FakeTable now evaluates `#name = :value` conditions; before, any unknown condition cancelled the transaction.
  - **Scope 5:** `docs/design/authorization.md` §12 states the rule and which action uses which pattern.
  - IAM: `ResearcherRole` gets `cognito-idp:AdminRemoveUserFromGroup` on the user pool, for the approval undo (least privilege, same resource as its AdminAddUserToGroup). It needs a deploy; see Follow-ups. deploy.py and README are unaffected (no new step or template).
  - Verify: `npm --prefix api test`: 367 tests, 367 pass. `tools/ci.sh`: CI OK (all steps ok, cfn-lint ok, python tests 76 ok).
