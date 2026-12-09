---
id: T-005
title: Admin API: permissions, roles, route mapping, audit
milestone: M1 Authorization
status: todo
depends: [T-001, T-002, T-003]
size: L
model: opus
human_input: none
---
# T-005: Admin API: permissions, roles, route mapping, audit

## Goal
The admin API for everything except users: permissions, roles (Cognito groups) and their permissions, route requirements, and the audit log, with the lockout protections.

## Background
Design: `docs/design/authorization.md` §3 (safety rules), §5 (data, audit), §9 (routes, IAM).

## Scope
1. `infrastructure/api.yaml`:
   - `AdminFunction` (`api/dist/admin`, added to `api/build.mjs`) with its log group, invoke permission and integration;
   - routes for the permission, role, route and audit endpoints in §9, all with `JweAuthorizer`;
   - `AdminRole`:
     - Cognito `ListGroups`, `GetGroup`, `CreateGroup`, `UpdateGroup`, `DeleteGroup` and `ListUsersInGroup` on the user pool;
     - `AuthzTable` read and write (including its indexes);
     - `apigateway:GET` on `arn:${AWS::Partition}:apigateway:${AWS::Region}::/apis/${HttpApi}/routes` (and `/routes/*`);
     - KMS via DynamoDB for the data key.
   - Env: `AUTHZ_TABLE`, `USER_POOL_ID`, `API_ID`.
   - If usage counting (T-011) is already merged: `USAGE_TABLE` and `dynamodb:UpdateItem` on `UsageTable`, like the other counting functions. If not, T-011 adds them.
2. `api/src/handlers/admin.ts` on the T-002 middleware with `require: 'admin'` for every route:
   - **permissions:** list with usage counts (`by-perm`), create, describe, retire. Retiring is refused while in use, and the response lists the uses. `admin` and `authenticated` are refused;
   - **roles:** list groups with their permissions; create a group with a description; edit the description; delete. Deleting is refused while the group has members, and always for `admin`. Set a role's permissions; removing `admin` from the `admin` role is refused;
   - **routes:** list the API's actual routes (`GetRoutes`) joined with their requirements. Flag routes that use the authorizer but have no requirement as unmapped, and list requirements for routes that no longer exist. Set a route's requirements: permissions must exist, and an `/api/admin/*` route must keep `admin`;
   - **audit:** a month at a time, newest first, paginated;
   - every change goes through `writeWithAudit` (audit entry and version bump in the same transaction).
3. Tests (`api/test/admin.test.ts`, Cognito, API Gateway and DynamoDB stubbed): each endpoint, each refusal above, validation, the audit entry for each change, and the version bump.

## Out of scope
User management (T-006) and the UI (T-008).

## Acceptance criteria
- [ ] All endpoints and refusals implemented and tested.
- [ ] The route consistency test (T-002) covers the new routes.
- [ ] IAM exactly as in Scope 1.
- [ ] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test
tools/ci.sh
```

## Follow-ups
-

## Progress log
