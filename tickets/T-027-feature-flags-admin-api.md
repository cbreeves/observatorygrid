---
id: T-027
title: Admin API: feature flags
milestone: M4 Feature flags
status: done
depends: [T-025, T-005]
size: S
model: opus
human_input: none
---
# T-027: Admin API: feature flags

## Goal
Admins can list the declared feature flags and set each to off, on for chosen roles, or on for everyone, audited, with preconditions enforced.

## Background
Design: `docs/design/feature-flags.md` §3 (states, `everyoneRequires`) and §6 (API). The admin function and `writeWithAudit` are from T-005.

## Scope
1. Routes on `AdminFunction` with `JweAuthorizer` (the `/api/admin/*` floor requires `admin`): `GET /api/admin/features`, `PUT /api/admin/features/{name}` and `DELETE /api/admin/features/{name}`, as in §6.
2. Handlers:
   - **list:** declared flags with description, `removeWith`, state, roles, last change, and whether `everyoneRequires` passes now; plus stored states for undeclared flags, marked stale;
   - **set:**
     - only declared flags;
     - `roles` must be non-empty and every role must exist (Cognito `GetGroup`);
     - `everyone` is refused (409, with the reason) while `everyoneRequires` fails;
     - writes through `writeWithAudit`, so the version bump refreshes every cache;
   - **delete:** only for undeclared flags.
3. Tests: each route, each refusal, the audit entry, the version bump, and stale handling.

## Acceptance criteria
- [x] Routes and rules as above, with tests.
- [x] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test
tools/ci.sh
```

## Follow-ups
- Flaky site test: `site/src/admin/admin.test.tsx` › "users: effective permissions are marked by source; removing a role is confirmed by name" fails intermittently (`getByRole('dialog')` not found; 1 of 3 isolated runs on unchanged code). Untouched here; likely needs a `findByRole`/`waitFor` on the dialog.
- Deploying: the three new routes need their `ROUTE#` requirement (`admin`); re-running `authz-bootstrap` after the deploy maps every `/api/admin/*` route in `api.yaml`, as the README says. Unmapped they fail closed.

## Progress log

### 2026-12-09
- The earlier interrupted run had left no changes; implemented from scratch.
- `api/src/handlers/admin.ts`: `GET /api/admin/features` (declared flags with description, `removeWith`, state, roles, `updatedAt`/`updatedBy`, `everyoneRequires`, `everyoneAllowed`, `everyoneBlockedReason`; plus `stale` stored states of undeclared flags, found through `by-perm` with `begins_with(pk, 'FLAG#')`), `PUT /api/admin/features/{name}` (declared flags only, else 404; `state` off|roles|everyone; `roles` required, non-empty and each checked with Cognito `GetGroup` for `roles`, refused for other states; `everyone` → 409 `precondition_failed` with the reason while `everyoneRequires` fails; unchanged state is a no-op; writes `FLAG#<name>/META` through `writeWithAudit`, action `flag.set`, before/after), `DELETE /api/admin/features/{name}` (409 `declared` for declared flags, 404 if nothing stored; audited `flag.delete`). `off` is stored as a state, not a delete, so "last changed" survives. Preconditions read `AdminDeps.env` (`process.env` in production); each precondition has a reason string, enforced by the type.
- `infrastructure/api.yaml`: the three routes on `AdminIntegration` with `JweAuthorizer`; `RESEARCHER_NOTICE_VERSION` on `AdminFunction` (for the `researchers` precondition). No IAM change: `AdminRole` already has GetItem/Query/PutItem/DeleteItem on AuthzTable and `by-perm`, and `cognito-idp:GetGroup`. `infrastructure/README.md` updated to match (rule 6; `deploy.py` needs no change).
- Tests (`api/test/admin.test.ts`): list (defaults, stored states, precondition pass/fail, stale, paging), set (roles, everyone, off, precondition refusal and pass, undeclared, invalid state/roles, unknown roles, Cognito failure, no-op), delete (stale, declared, missing, bad name), audit entries and version bump, and an `AuthzStore` cache seeing the change after the bump. Admin route count 18 → 21.
- Verify: `npm --prefix api test` → 289 pass, 0 fail. `tools/ci.sh` → CI OK (the first run hit the flaky site test above, which this ticket doesn't touch; the second run passed).
