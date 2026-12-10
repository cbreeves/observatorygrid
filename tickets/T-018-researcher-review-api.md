---
id: T-018
title: Researcher applications: review API
milestone: M3 Researchers
status: done
depends: [T-017, T-006]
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
- [x] Review routes and rules as above, with the tests in Scope 4.
- [x] IAM additions exactly as in Scope 1. (One addition beyond the list is needed and explained in the Progress log: `PutItem` for the audit entry.)
- [x] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test
tools/ci.sh
```

## Follow-ups
- **Bootstrap `tokensValidAfter` unit (pre-existing bug, likely important).** `infrastructure/deploy.py` `authz-bootstrap` writes `tokensValidAfter` in **milliseconds**, but the authorizer compares it with the token's `iat` in **seconds** (`api/src/handlers/authorizer.ts`), as `admin.ts` and this ticket write it. After bootstrap, every token of the bootstrapped admin would look stale until something rewrites the value in seconds. Fix the bootstrap (and its comment and test) to write seconds.
- **Reviewer pseudonymization in decision items.** Design §6: decisions a deleted *reviewer* made stay on the applicant's record with the reviewer pseudonymized. Decision items now carry `reviewerSub`; the account eraser does not yet rewrite it in other users' partitions (it needs an index on `reviewerSub`, or a scan). Needs its own ticket (eraser + a sparse GSI).
- **Approval race after the Cognito step.** If an approval's Cognito call succeeds and the decision write then loses to a concurrent rejection or withdrawal, the applicant keeps the `researcher` role without an approved application. The API returns 409 `conflict_role_added` telling the reviewer to remove the role in the Users tab, and logs it; it cannot undo it itself because the role has no `AdminRemoveUserFromGroup` (not in the approved IAM list). Consider adding that permission for an automatic rollback.
- **Flaky site test.** `site/src/admin/admin.test.tsx` "users: effective permissions are marked by source; removing a role is confirmed by name" failed once ("Unable to find … role dialog") in the first `tools/ci.sh` run and passed in the next run and in `tools/check.sh --area site`. Nothing in `site/` was changed by this ticket.
- `UsageReadFunction`'s `FUNCTION_NAMES` doesn't list `ResearcherFunction`, so its Lambda metrics aren't shown in the Usage tab.

## Progress log

### 2026-12-09
No earlier work was on the branch (clean tree, nothing committed for T-018), so this run started from the ticket. Dependencies T-017 and T-006 are `done`.

**Done**
- `api/src/lib/applications.ts` (new): the ApplicationsTable item types, `loadUser`, `queryAll` and `isCancelled`, moved out of `handlers/researcher.ts` so the applicant and review routes share them. There is no behaviour change for the applicant routes, except that submit and resubmit now also store the applicant's Cognito `username` (from the authorizer's principal). The review routes need it because the Cognito admin calls take a username, and the role has no `ListUsers` to map a sub to one. If an item has no username, the sub is used instead (that works for local users).
- `api/src/lib/researcher-review.ts` (new), mounted by `handlers/researcher.ts` on `ResearcherFunction`. Every route has `auth: researchers:review`, so the middleware enforces the permission in code.
  - `GET /api/researcher-applications?status=&cursor=&limit=`: the `queue` GSI, oldest first. With no status it lists pending, then rejected, approved, withdrawn. Paginated with an opaque cursor that is checked against the filter and status. The response includes `pendingCount` for T-022's header.
  - `GET /api/researcher-applications/{id}`: found through the `by-id` GSI, then a consistent read of the applicant's partition. It returns the application with every answer (including reviewer-only ones), all versions with their notice versions, `changedSinceLastRejection` (fields changed since the version last rejected), decisions with reviewer, message and internal note, the applicant's other applications, and account facts from `AdminGetUser`/`AdminListGroupsForUser`: account age, email verified, MFA, sign-in method (password or provider name, never the provider's user id) and whether they are already a researcher. Each item is marked `mine` for the reviewer's own.
  - `POST …/{id}/decision`: the body requires `version`, the version reviewed. Approve runs `AdminAddUserToGroup('researcher')`, then `tokensValidAfter` (seconds, as `admin.ts` does), then `writeWithAudit`. If Cognito fails the response is 502 and nothing is written. Reject requires `resubmission`: `edit`, `after_days` (`days` 1–365, default 30, stored as an `after` date) or `banned`. `message` and `note` are optional, each ≤ 2,000 characters; blank counts as absent, and control characters other than newline/tab are refused. The application Put is conditional on `status = pending AND version = <reviewed>`, the decision item is `…#D#<at>`, and the `OPEN` marker is deleted, all in the audited transaction. Usage events: `researcher.approved` and `researcher.rejected`.
  - `PUT …/{id}/resubmission`: only on a rejected application, conditional on status and version. It is recorded as a decision item (`decision: 'resubmission'`) and audited. `after_days` counts from the change. A `message` is refused, since a terms change sends nothing to the applicant.
  - The reviewer's own application is refused (403 `own_application`) for decisions and terms changes, whatever other permissions they hold. They can still view it.
  - Audit entries: `researcher.approve`, `researcher.reject` and `researcher.resubmission.set`, with target `APPLICATION#<id>` and `targetSub` set to the applicant, so erasure pseudonymizes them. They record status, version and resubmission, and only *whether* a message or note was given, never their text.
- `infrastructure/api.yaml`:
  - four review routes on `ResearcherIntegration` with `JweAuthorizer`;
  - env `USER_POOL_ID` and `AUTHZ_TABLE`;
  - role statement `ReviewApplicants`: `AdminAddUserToGroup`, `AdminGetUser` and `AdminListGroupsForUser` on the user pool;
  - AuthzTable `UpdateItem`, limited to `USER#*` with attributes `pk, sk, tokensValidAfter`, and to `CONFIG` with `pk, sk, version` (the version bump in `writeWithAudit`).
- Bootstrap: `deploy.py` gains `BOOTSTRAP_REVIEW_ROUTES`, which maps the four routes to `researchers:review`. `infrastructure/README.md` is updated to match (rule 6). `tests/python/test_deploy_bootstrap.py` checks the mapping, and a new test checks the list equals the review routes in `api.yaml`.
- Tests: `api/test/researcher-review.test.ts` (new, 28 tests) covers:
  - each route, and the permission enforced in code (403 for admin without `researchers:review`, with no reads);
  - the queue's order, filtering, paging and cursor checks;
  - the detail's contents;
  - approve's order (Cognito → tokensValidAfter → transaction) and its Cognito failure path;
  - each rejection option and its validation;
  - stale-version, not-pending and concurrent-decision refusals, including an approval that loses after the role was added;
  - self-review refused;
  - changing terms, including lifting a ban and shortening a wait, with its refusals;
  - audit entries and usage events.

  It uses the real `AuthzStore.writeWithAudit` over a fake DynamoDB. `api/test/researcher.test.ts` now supplies the new deps and checks that `username` is stored.

**Deviation: IAM.** Scope 1 lists `UpdateItem` on AuthzTable "for `USER#` items and audit, through `writeWithAudit`". `writeWithAudit` *puts* the audit entry, and a transaction's Put needs `dynamodb:PutItem`. I added `AuthzAuditEntries`: `PutItem` on AuthzTable, limited to `AUDIT#*` and the audit entry's attributes. Without it, every decision would be denied. No wildcard actions or resources were added. The `LeadingKeys`/`Attributes` conditions follow the erasure statements' pattern. They can only be verified against AWS, at deploy (T-024).

**Verification**
- `npm --prefix api test`: 268 tests, all pass.
- `tools/check.sh`: OK (api, infrastructure/cfn-lint, python tests).
- `tools/ci.sh`: the first run failed one **site** test (`admin.test.tsx`, a dialog not found; see Follow-ups). `site/` is unchanged and the test passed on rerun. The second run was **CI OK** on every step.

