---
id: T-001
title: Authorization table and library
milestone: M1 Authorization
status: todo
depends: [T-000]
size: M
model: opus
human_input: none
---
# T-001: Authorization table and library

## Goal
The data and logic every later authorization ticket builds on: a DynamoDB table for permissions, role grants, direct grants, route requirements and the audit log, and a tested library that reads it and decides what a caller may do.

## Background
Design: `docs/design/authorization.md` §3 (model, reserved names, safety rules), §5 (table layout, caching, audit), §8 (the library is shared by the authorizer and the admin function).

## Scope
1. `infrastructure/api.yaml`: `AuthzTable` as in §5. Use `pk`/`sk` keys, the GSI `by-perm` (sk → pk), and sparse GSIs `audit-by-actor` and `audit-by-target` on `actorSub`/`targetSub` with `sk` as the sort key, for erasure (§5.1). Set `PAY_PER_REQUEST`, PITR, `DeletionPolicy`/`UpdateReplacePolicy: Retain`, deletion protection, SSE with `DataKey`, and no TTL. Add a `com.aws.cloudformation.Context` metadata block in the style of the other tables, and an `AuthzTableName` output. No function gets access yet.
2. `api/src/lib/config.ts`: `authzTable` (`AUTHZ_TABLE`).
3. `api/src/lib/authz.ts`:
   - permission-name validation (regex and length from §3), reserved names `admin` and `authenticated`;
   - pure evaluation: `effectivePermissions(direct, groups, roleGrants)` (always includes `authenticated`) and `isAllowed(routeKey, required, effective)`. The latter enforces fail-closed (no requirement → deny) and the admin floor (`/api/admin/*` always needs `admin`, in addition to anything mapped);
   - a cached reader of routes and role grants. It checks `CONFIG/VERSION` at most every 10 s and reloads the `ROUTE#`/`ROLE#` items only when the version changed. A failed reload keeps serving the last good data and logs the error. With no data loaded yet, it denies;
   - `loadUser(sub)`: direct grants and `tokensValidAfter` in one `Query`;
   - `writeWithAudit(items, auditEntry)`: one `TransactWriteItems` that applies the changes, writes the `AUDIT#<yyyy-mm>` entry, and increments `CONFIG/VERSION`. Audit entries identify people only by `sub`.
4. Tests in `api/test/authz.test.ts`, with the DynamoDB client stubbed (no AWS). Cover: validation; every evaluation rule (fail-closed, admin floor that a mapping cannot remove, `authenticated`, multiple requirements all required); cache refresh on version change only; a failed reload keeping the last data; and the audit entry and version bump in the same transaction.

## Out of scope
Using the table from any function (T-003, T-005), the admin API, and bootstrap data (T-004).

## Acceptance criteria
- [ ] `AuthzTable` and its indexes in `api.yaml` as in §5; cfn-lint clean.
- [ ] `lib/authz.ts` with the functions above; no AWS calls in tests.
- [ ] Tests for each rule listed in Scope 4.
- [ ] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test
tools/ci.sh
```

## Follow-ups
-

## Progress log
