---
id: T-018
title: Researcher applications: review API
milestone: M3 Researchers
status: todo
depends: [T-017, T-006, T-025]
size: M
model: opus
human_input: none
---
# T-018: Researcher applications: review API

## Goal
Holders of `researchers:review` can list and read applications, approve one (adding the user to `researcher`, invisibly to them), or reject one with a resubmission option and optional messages. They can also change a rejection's resubmission terms later. All of it is audited.

## Background
Design: `docs/design/researcher-applications.md` §3 (rejection options, changing terms, no self-review), §4 (permissions), §5 (review routes and rules). Role changes and `tokensValidAfter` work as in T-006 (`authorization.md` §4.1).

## Scope
1. `infrastructure/api.yaml`:
   - the review routes from §5 on `ResearcherFunction`, with `JweAuthorizer`;
   - role additions: Cognito `AdminAddUserToGroup`, `AdminGetUser` and `AdminListGroupsForUser` on the user pool; `UpdateItem` on `AuthzTable` (for `USER#` items and audit, through `writeWithAudit`);
   - env `USER_POOL_ID`, `AUTHZ_TABLE`.
2. Bootstrap maps the review routes to `researchers:review` (update its tests). The handler also requires it in code.
3. Handlers:
   - **queue:** by status, pending first, oldest first, paginated;
   - **detail:** application, versions with a diff since the last rejection, decisions with messages and internal notes, earlier applications, account facts (account age, email verified, MFA, sign-in method), and the accepted notice version;
   - **approve:** `AdminAddUserToGroup('researcher')`, then `tokensValidAfter`, then the decision through `writeWithAudit`. If Cognito fails, nothing is recorded;
   - **reject:** `resubmission` is required (`edit` / `after_days` with `days` 1–365, default 30 / `banned`); `message` and `note` are optional, each ≤ 2,000;
   - **change resubmission terms:** only on a rejected application, audited;
   - decisions are conditional on the application's current status **and version**;
   - the reviewer's own application is refused;
   - usage events `researcher.approved` and `researcher.rejected`.
4. Tests:
   - each route;
   - approve's order and its Cognito failure path;
   - each rejection option and its validation;
   - the concurrent-decision and stale-version refusals;
   - self-review refused;
   - changing terms (including lifting a ban);
   - audit entries;
   - the permission enforced in code.

## Out of scope
Emails (T-019) and the UI (T-022).

## Acceptance criteria
- [ ] Review routes and rules as above, with the tests in Scope 4.
- [ ] IAM additions exactly as in Scope 1.
- [ ] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test
tools/ci.sh
```

## Follow-ups
-

## Progress log
