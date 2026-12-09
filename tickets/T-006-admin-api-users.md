---
id: T-006
title: Admin API: users, role membership, direct grants, revocation
milestone: M1 Authorization
status: done
depends: [T-005]
size: M
model: opus
human_input: none
---
# T-006: Admin API: users, role membership, direct grants, revocation

## Goal
Admins can find a user, see their roles, direct and effective permissions and MFA status, change their roles and direct grants, revoke their tokens, or sign them out everywhere. Role changes take effect on the user's next request, invisibly to them.

## Background
Design: `docs/design/authorization.md` §4.1 (`tokensValidAfter`), §9 (user routes and IAM), §3 (lockout rules).

## Scope
1. `infrastructure/api.yaml`:
   - user routes from §9 on `AdminFunction`;
   - `AdminRole` gains Cognito `ListUsers`, `AdminGetUser`, `AdminListGroupsForUser`, `AdminAddUserToGroup`, `AdminRemoveUserFromGroup` and `AdminUserGlobalSignOut` on the user pool;
   - auth table `Query` on `by-sub` and `DeleteItem`, for sign out everywhere;
   - env `AUTH_TABLE`.
2. `api/src/handlers/admin.ts`:
   - **search:** email prefix (`ListUsers` filter `email ^= "..."`), at most 20 results: `sub`, email, name, status;
   - **detail:** groups, direct grants, effective permissions, MFA (from `AdminGetUser`);
   - **set roles:** compute the add and remove sets, apply them in Cognito, then set `tokensValidAfter = now`, with an audit entry. If Cognito fails partway, report what was applied; the audit entry records what actually changed;
   - **set direct grants:** permissions must exist; `tokensValidAfter` is not needed (grants are read live);
   - **revoke:** set `tokensValidAfter = now`;
   - **sign out everywhere:** `AdminUserGlobalSignOut` plus `deleteAllSessions`;
   - **refusals:** removing the last member of `admin`; an admin removing their own `admin` (by role or grant); signing out yourself through this endpoint.
3. Tests for each operation and refusal, and for partial Cognito failure.

## Out of scope
Account erasure (T-010) and the UI (T-008).

## Acceptance criteria
- [x] All operations and refusals implemented and tested.
- [x] Role changes set `tokensValidAfter`; direct-grant changes don't.
- [x] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test
tools/ci.sh
```

## Follow-ups
- **Blocks T-009 (T-004 scope):** `deploy.py authz-bootstrap` writes `tokensValidAfter` in *milliseconds*
  (`int(now.timestamp() * 1000)`, with a comment claiming the authorizer uses milliseconds), but the
  authorizer compares it with the access token's `iat`, in *seconds* (`authorizer.ts`:
  `claims.iat >= user.tokensValidAfter`). Every token of the bootstrapped admin would be rejected as
  stale, permanently. The admin API (this ticket) writes seconds. Fix bootstrap to write seconds,
  and its test and README.
- T-009: the six new `/api/admin/users…` routes are unmapped (denied to everyone) after deploying until
  `authz-bootstrap` is re-run (it maps every `/api/admin/*` route in `api.yaml` to `admin`, idempotently).
- The "last member of `admin`" check and the Cognito removal are not atomic (Cognito has no
  transactions): two admins removing each other at the same moment could both succeed. Recovery is
  `authz-bootstrap`. Could be narrowed with a lock item in `AuthzTable` if it matters.
- If the audited write fails *after* Cognito role changes were applied, the request returns 500 and the
  change has no audit entry or `tokensValidAfter` (it still takes effect within 15 minutes). Logged; a
  retry of the same request writes nothing because Cognito already matches. Consider recording it anyway.

## Progress log

### 2026-12-09
- Earlier interrupted run left no changes; implemented from the T-005 base.
- `api/src/handlers/admin.ts`: user routes `GET /api/admin/users?q=` (Cognito `ListUsers`, filter
  `email ^= "<prefix>"`, prefix lowercased, quotes/backslashes/control characters refused, limit 20;
  returns sub, email, name, status, enabled; never the Cognito username), `GET /users/{sub}` (groups,
  direct grants, effective permissions, MFA from `AdminGetUser`), `PUT /users/{sub}/roles`,
  `PUT /users/{sub}/permissions`, `POST /users/{sub}/revoke`, `POST /users/{sub}/signout`. A sub is
  mapped to the Cognito username with `ListUsers` filter `sub = "..."` (usernames differ from subs for
  social sign-in); unknown sub → 404, malformed → 400.
  - Set roles: removals first, then additions (a partial failure leaves less access, never more). If a
    Cognito call fails after something was applied: 502 `partial_failure` with `applied`/`failed`, and the
    audit entry records the roles actually held (`incomplete: true`); `tokensValidAfter` is set in the same
    transaction as the audit entry. If the first call fails, nothing is written.
  - `tokensValidAfter` is epoch seconds (`floor(now/1000)`), matching the authorizer's `iat` comparison.
  - Direct grants: permissions must exist (checked, plus a `ConditionCheck` in the transaction); no
    `tokensValidAfter`.
  - Refusals (409): `last_admin` (removing the last member of the `admin` group), `self_lockout` (an
    admin removing their own `admin` role or direct grant), `self_signout`.
  - `deleteSessions` is injected (`deleteAllSessions` in production) so tests never touch AWS.
- `infrastructure/api.yaml`: six user routes on `AdminFunction`; `AdminRole` gains `ListUsers`,
  `AdminGetUser`, `AdminListGroupsForUser`, `AdminAddUserToGroup`, `AdminRemoveUserFromGroup`,
  `AdminUserGlobalSignOut` on the user pool, `dynamodb:Query` on the auth table's `by-sub` index and
  `dynamodb:DeleteItem` on the auth table; env `AUTH_TABLE`. No wildcards. README's admin Lambda line
  mentions users; `deploy.py` needs no change (bootstrap reads admin routes from `api.yaml`).
- Tests (`api/test/admin.test.ts`): search and its validation, detail (incl. paging groups, username
  mapping), set roles (add/remove order, no-op, unknown/invalid roles, last admin, self removal, partial
  failure, failure of the first call), direct grants (incl. self removal of `admin`, retired-meanwhile
  409, `tokensValidAfter` untouched), revoke, sign out (incl. self refusal, Cognito failure before
  sessions are deleted), 404/400 on every user route, audit entries. Admin-floor test now covers 18 routes.
- Deviations: revoke and sign out also write audit entries (every admin change is audited, §5); sign out
  everywhere also sets `tokensValidAfter` so access tokens still within their 15 minutes stop working
  at once.
- Verify: `npm --prefix api test` → 160 pass, 0 fail; `tools/ci.sh` → CI OK.
- Found a bootstrap/authorizer unit mismatch (T-004 scope): see Follow-ups; it must be fixed before T-009.
