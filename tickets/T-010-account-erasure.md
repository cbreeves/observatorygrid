---
id: T-010
title: Account erasure across stores, with audit pseudonymization
milestone: M1 Authorization
status: done
depends: [T-005]
size: M
model: opus
human_input: none
---
# T-010: Account erasure across stores, with audit pseudonymization

## Goal
Deleting an account erases the person from every store through one routine that later stores (observability) extend. The audit log keeps every entry, but the deleted user's `sub` is replaced by a stable pseudonym.

## Background
Design: `docs/design/authorization.md` §5.1 and §11 decision 6. Privacy policy: deletion is immediate; backups and logs age out within 30 days. Today's deletion steps are in `api/src/handlers/auth.ts` (`deleteAccount`).

## Scope
1. `api/src/lib/erasure.ts`: `eraseUser(sub)` runs an ordered list of erasers, each idempotent, so a retry after a partial failure completes the job:
   - today's steps: Cognito global sign-out and delete; email contact; profile; sessions;
   - the `AuthzTable` `USER#<sub>` items;
   - audit pseudonymization: find entries through `audit-by-actor` and `audit-by-target`, and replace `actorSub`/`targetSub` (and any `sub` inside `before`/`after`) with `deleted-user-<random id>`. The id is generated once per erasure and reused across all entries, so they stay linked to each other but not to the person.
2. `deleteAccount` calls `eraseUser`, with the same user-facing behaviour as today.
3. `AuthRole` gains what the new erasers need (`AuthzTable` `Query`/`DeleteItem`/`UpdateItem` on `USER#` and audit items, through their indexes), and nothing more.
4. Tests (`api/test/erasure.test.ts`, stores stubbed):
   - after `eraseUser`, no store returns anything for the `sub`;
   - audit entries keep their action and time;
   - one pseudonym across entries;
   - a retry after a failure in each eraser completes;
   - the order of erasers is fixed and asserted.
5. A comment at the eraser list: a new store adds its eraser here, plus a test.

## Out of scope
Observability stores (later). Erasure of other users' data is not touched.

## Acceptance criteria
- [x] `eraseUser` with the erasers above, used by account deletion.
- [x] Tests for each point in Scope 4.
- [x] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test
tools/ci.sh
```

## Follow-ups
- `createdBy`/`grantedBy`/`updatedBy` on `PERM#`, `ROLE#` and `ROUTE#` items still hold a deleted admin's sub. Erasing or pseudonymizing them needs a way to find them (no index today) and rights the auth function does not have; a ticket should decide.
- `docs/design/authorization.md` §5 says only the admin function writes `AuthzTable`. That is still true for grants, but the auth function now has the narrow erasure rights described in `api.yaml`. The design doc could say so.
- T-009 (deploy) should delete a test account that has an audit entry, to exercise the new `dynamodb:LeadingKeys`/`dynamodb:Attributes` IAM conditions against real DynamoDB. Unit tests cannot check them.
- An audit entry written moments before erasure may not be in the eventually consistent `audit-by-*` indexes yet, and would keep the sub. Admin actions by the user being deleted at that same moment are unlikely. A delayed second pass, for example from the table stream, would close the gap.

## Progress log

### 2026-12-09
- Earlier interrupted run had left no changes (clean tree), so the work started from `main`'s state.
- Added `api/src/lib/erasure.ts`: `eraseUser(subject, deps)` runs the frozen `ERASERS` list in this order: `authz-user` (`USER#<sub>` items), `audit-pseudonymize`, `email-contact`, `profile`, `cognito-user` (global sign-out, delete), `sessions`. Each eraser is idempotent, and the list carries the comment for adding new stores.
- Audit pseudonymization finds entries through `audit-by-actor`/`audit-by-target`, reads each one (consistent Query on its exact key), and replaces the sub in `actorSub`, `targetSub`, `target` (e.g. `USER#<sub>`) and anywhere in `before`/`after`, keys included. `action`/`at`/`pk`/`sk` are never touched. The update is conditional on the old `actorSub`/`targetSub`, so a concurrent erasure of the other party is re-read and redone, not overwritten.
- `deleteAccount` now calls `eraseUser` and keeps the same checks, responses and cookie. `deleteProfile`/`deleteAllSessions` moved into the erasers; their only caller was `deleteAccount`.
- `api.yaml`: `AuthRole` gains `Query`+`DeleteItem` on `AuthzTable` restricted to `LeadingKeys USER#*`, `Query` on `AUDIT#*`, `UpdateItem` on `AUDIT#*` restricted to the attributes `pk, sk, actorSub, targetSub, target, before, after`, and `Query` on the two audit indexes. No `PutItem`, no `GetItem`, nothing on `PERM#`/`ROLE#`/`ROUTE#`/`CONFIG`. `AuthFunction` gets `AUTHZ_TABLE`. The `AuthzTable` metadata now names this exception. No deploy steps changed, so `deploy.py`/README are unchanged.
- Tests: `api/test/erasure.test.ts` (15 tests, in-memory fakes of the three tables with their indexes, Cognito and SES) covers: no store returns anything for the sub, and the sub and email appear nowhere; audit entries keep pk/sk/action/time; one pseudonym across all entries and fields; the default pseudonym format; a retry after a fault in each eraser (most after partial progress) completes with still one pseudonym; repeating a finished erasure is a no-op; the fixed order, both the list and the call order; the concurrent-rewrite race; another user's data untouched. A mutation check (dropping the stored-pseudonym reuse) makes the audit retry test fail, as intended.
- Verify: `npm --prefix api test`: 153 pass, 0 fail. `tools/ci.sh`: CI OK.
- Deviations:
  - The signature is `eraseUser({ sub, username, email }, deps)`, not `eraseUser(sub)`. Cognito needs the username, which differs from the sub for social sign-in, and SES needs the email. Looking either up from the sub would need more IAM (`ListUsers`) or a profile that may already be gone on retry.
  - Order: the ticket lists Cognito first. It runs late here, as in today's code, because once the Cognito user is gone the person cannot sign in to retry. Grants go first, so a part-way failure never leaves privileges behind.
  - Retry and the pseudonym: so that a retry keeps the same pseudonym, the erasure stores it in `AuthTable` as `ERASURE#<sub>`, using the auth function's existing rights there. The item has a 30-day TTL and is deleted as soon as the audit eraser finishes. It is not stored in `AuthzTable`, because that would need `UpdateItem` on `USER#*`, which could create grants.

- 2026-12-09 (merge fix, interactive session): merging after T-006 failed `api typecheck`. T-006's admin "sign out everywhere" imports `deleteAllSessions` from `lib/sessions.ts`, which this ticket had removed. Restored it there unchanged (erasure keeps its own injected-client eraser). `tools/check.sh --area api` passes; the runner re-ran `tools/ci.sh` on the merge.
