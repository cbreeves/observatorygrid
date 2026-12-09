---
id: T-010
title: Account erasure across stores, with audit pseudonymization
milestone: M1 Authorization
status: todo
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
- [ ] `eraseUser` with the erasers above, used by account deletion.
- [ ] Tests for each point in Scope 4.
- [ ] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test
tools/ci.sh
```

## Follow-ups
-

## Progress log
