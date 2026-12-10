---
id: T-045
title: Erase deleted users from metadata and reviewer decisions
milestone: M7 Follow-ups
status: done
depends: []
size: M
model: opus
human_input: none
---
# T-045: Erase deleted users from metadata and reviewer decisions

## Goal
Deleting an account removes the person from every place their `sub` is stored, as decided in `docs/design/authorization.md` §11 decision 6 ("account deletion erases the person from every store"), including fields written by them as an admin or reviewer.

## Background
Follow-ups from T-010, T-017 and T-018:
- `createdBy`/`grantedBy`/`updatedBy` on `PERM#`, `ROLE#…/PERM#`, `USER#…/PERM#`, `ROUTE#` and `FLAG#` items in `AuthzTable` still hold a deleted admin's `sub`.
- `reviewerSub` on researcher decision items (`APP#…#D#<at>`) in other users' partitions still holds a deleted reviewer's `sub` (`docs/design/researcher-applications.md` §6 says they're pseudonymized).
- `docs/design/authorization.md` §5 says only the admin function writes `AuthzTable`, but the auth function now has narrow erasure rights (`api.yaml`).

## Scope
1. **Find without scanning:** add sparse GSIs (or reuse an existing one) so the eraser can query items by `createdBy`/`grantedBy`/`updatedBy` (for example a single `by` attribute written alongside them, back-filled by a one-off step in `deploy.py`, or one index per attribute) and by `reviewerSub` on the applications table. Choose the simplest option and record the choice in the design docs.
2. **Erase:** extend the account eraser (`api/src/lib/erasure.ts`) with erasers that rewrite those attributes to the user's existing `deleted-user-<id>` pseudonym (the same id as their audit entries). Keep the eraser order rule (privileges first).
3. **IAM:** least privilege only (CLAUDE.md rule 3). `AuthRole` gets `Query` on the new indexes and `UpdateItem` limited by `dynamodb:Attributes` to the attributes it rewrites. No `Scan`, no `*`. If this can't be done without widening a policy, stop and set the ticket to `blocked` with the reason.
4. **Tests:** each attribute rewritten; nothing else on the items changes; failure paths (a missing index result, a conditional-check failure) leave the erasure retryable; IAM conditions are covered by the template tests that exist for T-010's rights.
5. **Docs:** `authorization.md` §5 and §5.1 describe the auth function's erasure rights and the new indexes; `researcher-applications.md` §6 says how reviewer pseudonymization is done; `infrastructure/README.md` covers any new deploy step (rule 6).

## Out of scope
- The eventual-consistency gap for entries written moments before erasure (T-010 follow-up, accepted).
- Deploying (rule 2): the log lists the deploy and any back-fill step the human must run.

## Acceptance criteria
- [x] A deleted admin's or reviewer's `sub` no longer appears in any `AuthzTable` metadata attribute or decision item (tests).
- [x] IAM stays least-privilege; design docs and README updated.
- [x] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test
tools/ci.sh
```

## Follow-ups
- After the deploy, check the PartiQL rewrite against real DynamoDB once (see the log): the docs say a PartiQL `UPDATE` whose `WHERE` matches nothing fails with `ConditionalCheckFailedException` and that `dynamodb:PartiQLUpdate` takes `LeadingKeys`/`Attributes` conditions, but this was not run against AWS (rule 2) or DynamoDB Local.
- `local-infra/` has no erasure smoke test; one that deletes a seeded admin and reviewer against DynamoDB Local would exercise the PartiQL statements end to end.

## Progress log

### 2026-12-09 — done
**What was done**
- `api/src/lib/erasure.ts`: two new erasers, `authz-metadata` (`createdBy`/`grantedBy`/`updatedBy` on `PERM#`, `ROLE#…/PERM#`, `USER#…/PERM#`, `ROUTE#`, `FLAG#` items) and `reviewer-decisions` (`reviewerSub` on `APP#…#D#…` items in other users' partitions). Both rewrite the attribute to the user's pending `deleted-user-<id>` pseudonym (the same one their audit entries get; created lazily, only if there is something to rewrite). Order: `authz-user` (privileges first), `authz-metadata`, `reviewer-decisions`, `audit-pseudonymize`, then the rest unchanged.
- Finding without a scan: **reused the existing `audit-by-actor` index** (scope item 1 allows reusing one). Every admin change and every review decision is audited in the same transaction with `actorSub` = writer and `target` = the item's pk or `APPLICATION#<id>`. The eraser reads those entries, queries each target partition (applications: `by-id` index, then `begins_with(sk, '<app sk>#D#')`), and rewrites attributes still equal to the sub. Running before the audit eraser keeps a retry able to find everything.
- Each rewrite is a conditional PartiQL `UPDATE "<table>" SET "<attr>" = ? WHERE "pk" = ? AND "sk" = ? AND "<attr>" = ?`; `ConditionalCheckFailedException` (item gone or attribute changed) is skipped.
- `infrastructure/api.yaml` `AuthRole`: `ErasureMetadataRead` (Query, LeadingKeys `PERM#* ROLE#* ROUTE#* FLAG#*`), `ErasureMetadataRewrite` (`dynamodb:PartiQLUpdate`, LeadingKeys `PERM#* ROLE#* USER#* ROUTE#* FLAG#*`, Attributes `pk sk createdBy grantedBy updatedBy`), `ErasureApplicationsById` (Query on `ApplicationsTable/index/by-id`), `ErasureReviewerRewrite` (`dynamodb:PartiQLUpdate`, LeadingKeys `USER#*`, Attributes `pk sk reviewerSub`). No Scan, no `*`, no new `UpdateItem`/`PutItem`. The tables' `must` notes are updated.
- Tests: `api/test/erasure.test.ts` (fake now supports the PartiQL statement, limited to what the IAM policy allows and never creating items, the `by-id` index and `begins_with`): each attribute rewritten and nothing else on the items changed; items overwritten by another admin, a retired permission and an erased applicant are left alone and nothing is created; a conditional-check failure from a concurrent change or delete is skipped; an index key whose audit entry is gone is skipped; fault-and-retry tests for both new erasers; the order test. New `tests/python/test_api_iam.py` covers the auth role's erasure rights (T-010's and the new ones) and checks that the eraser's attribute and partition lists match the policy; a mutation (PartiQLUpdate → UpdateItem) makes it fail.
- Docs: `authorization.md` §5 (the auth function's rights on `AuthzTable`, in a table, and why PartiQL) and §5.1 (item 5: what is rewritten, the index choice and why, eraser order); `researcher-applications.md` §6 (how reviewers are pseudonymized); `api/src/lib/authz.ts` header note.

**Deviations from the ticket**
- No new GSIs and so no back-fill step: the audit log's `audit-by-actor` index already finds every item a person wrote, and CloudFormation adds at most one GSI per table per stack update (an index per attribute would have needed three deploys). Recorded in `authorization.md` §5.1.
- `dynamodb:PartiQLUpdate` instead of `UpdateItem` (scope item 3): `UpdateItem` creates a missing item, so `UpdateItem` on `ROLE#*`/`USER#*` would have let the auth function create a grant (the authorizer counts any `ROLE#…/PERM#…` item via `by-perm`), which the table's `must` forbids. A PartiQL `UPDATE` only edits existing items (AWS docs: the service reference describes `PartiQLUpdate` as "edit an existing item's attributes", and the UPDATE reference says a `WHERE` that matches nothing returns `ConditionalCheckFailedException`). Both actions take `LeadingKeys` and `Attributes` conditions.
- The ticket refers to template tests for T-010's rights; none existed, so `tests/python/test_api_iam.py` is new.
- `infrastructure/README.md` and `deploy.py`: unchanged, because there is no new deploy step (rule 6 does not apply).

**Verification**
- `npm --prefix api test`: 345 tests, 345 pass.
- `tools/ci.sh`: CI OK (api typecheck, tests, bundle; site build and tests; cfn-lint; python tests, 83 run).

**For the human (rule 2: not done here)**
- Deploy the API stack as usual (`python3 infrastructure/deploy.py api`). It changes only `AuthRole`'s policy and the auth Lambda's code. There is no back-fill: metadata written before this deploy is found through the existing audit entries.
- After deploying, check once with a throwaway account: give it `researchers:review` and `admin` (with MFA), have it create a permission, grant one to a role, change a flag and reject a test application, then delete that account (account deletion, `POST /api/auth/account/delete`). Expected: the deletion succeeds; in `AuthzTable` the `createdBy`/`grantedBy`/`updatedBy` on those items, and in `ApplicationsTable` the decision's `reviewerSub`, read `deleted-user-<id>`, the same id as the account's audit entries. If the deletion fails with `AccessDenied` on `ExecuteStatement`, the PartiQL conditions behave differently from the docs: nothing is lost (the erasure is retryable and Cognito is deleted last), but report it back as a ticket.

### 2026-12-09 — merge fix (interactive session)
- The merge with `react-site-and-cloudformation` failed `api tests`: T-048 (merged meanwhile) requires every `ForAllValues` on `dynamodb:Attributes` to also have `Null: {dynamodb:Attributes: 'false'}`, and `ErasureMetadataRewrite` and `ErasureReviewerRewrite` lacked it. Added it to both, with the same comment as the other statements.
- Deploy check, in addition to the one above: if DynamoDB doesn't populate `dynamodb:Attributes` for PartiQL `UPDATE`, the `Null` condition denies these rewrites (fail closed), and deleting an admin or reviewer account would fail at this eraser. The throwaway-account check above shows it either way; if it's denied, open a ticket instead of removing the condition.
