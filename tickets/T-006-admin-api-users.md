---
id: T-006
title: Admin API: users, role membership, direct grants, revocation
milestone: M1 Authorization
status: todo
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
- [ ] All operations and refusals implemented and tested.
- [ ] Role changes set `tokensValidAfter`; direct-grant changes don't.
- [ ] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test
tools/ci.sh
```

## Follow-ups
-

## Progress log
