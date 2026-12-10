---
id: T-001
title: Authorization table and library
milestone: M1 Authorization
status: done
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
- [x] `AuthzTable` and its indexes in `api.yaml` as in §5; cfn-lint clean.
- [x] `lib/authz.ts` with the functions above; no AWS calls in tests.
- [x] Tests for each rule listed in Scope 4.
- [x] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test
tools/ci.sh
```

## Follow-ups
- T-003/T-005: the cache reads role grants through `by-perm` with one query per existing `PERM#` item (the design's layout has no single partition for role grants). Fine for tens of permissions; if permissions grow into the hundreds, consider a denormalized `ROLE#…/META` item or a `CONFIG/ROLES` item written in the same transaction.
- T-005: `writeWithAudit` always bumps `CONFIG/VERSION`, including for user-only changes (direct grants, `tokensValidAfter`). Harmless (one extra cache reload), but the admin API may want an option to skip it.
- T-010: erasure can use `audit-by-actor`/`audit-by-target` (KEYS_ONLY) to find entries; the audit item also has `at`, so rewriting `actorSub`/`targetSub` keeps the time.

## Progress log

### 2026-12-09
- No earlier work was in the worktree (clean tree, no commits past the T-001–T-016 setup commit), so the ticket was implemented from the start.
- `infrastructure/api.yaml`: `AuthzTable` (pk/sk, PAY_PER_REQUEST, PITR with a 30-day window like `ProfileTable`, Retain/UpdateReplace Retain, deletion protection, SSE with `DataKey`, no TTL, Context metadata). GSIs: `by-perm` (sk → pk, INCLUDE `permissions` so route requirements can be read from it), sparse `audit-by-actor` and `audit-by-target` (actorSub/targetSub → sk, KEYS_ONLY). `AuthzTableName` output. No function or IAM policy refers to it. `DataKey` context updated to name the new table. `deploy.py`/README need no change (no new stack or step).
- `api/src/lib/config.ts`: `authzTable` (`AUTHZ_TABLE`).
- `api/src/lib/authz.ts`: name validation (§3 regex, 64 chars) and `checkPermissionName(name, use)` for the reserved names; `effectivePermissions`, `isAdminRoute`, `isAllowed` (fail closed, all listed required, admin floor); `AuthzStore` with `snapshot()`/`authorize()` (version check at most every 10 s, reload only on change, shared in-flight refresh, failed reload keeps last data and logs, nothing loaded → deny), `loadUser(sub)` (one consistent `Query USER#<sub>`), `writeWithAudit(items, entry)` (one `TransactWriteItems`: changes + `AUDIT#<yyyy-mm>` put + `ADD version 1`; audit identifies people only by sub; refuses more than 98 changes).
- Deviation: after a reload caused by a version change, the cache does one extra confirming reload at the next check (10 s later), because the routes and role grants are read from the `by-perm` GSI, which is eventually consistent; without it, a reload racing the index could cache a partial change until the next change. With an unchanged version and no recent change, it never reloads (tested).
- `api/test/authz.test.ts`: 17 tests with an in-memory stubbed DocumentClient (no AWS), covering validation, every evaluation rule, cache refresh on version change only, failed reload / failed version check keeping last data, initial-failure deny, loadUser, and the audit entry + version bump in the same transaction.
- Verify: `npm --prefix api test` → 21 pass, 0 fail; `tools/ci.sh` → CI OK.
