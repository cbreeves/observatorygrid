---
id: T-005
title: Admin API: permissions, roles, route mapping, audit
milestone: M1 Authorization
status: done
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
- [x] All endpoints and refusals implemented and tested.
- [x] The route consistency test (T-002) covers the new routes.
- [x] IAM exactly as in Scope 1.
- [x] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test
tools/ci.sh
```

## Follow-ups
- `tools/check.sh --area site` fails with `TS6053: tsconfig.json not found`: it runs `npm --prefix site exec -- tsc -b` from the repo root, so `tsc -b` looks for `./tsconfig.json`. `tools/ci.sh`'s site build is unaffected. Fix: `tsc -b site` or run from `site/`.
- `PUT /api/admin/routes/{routeKey}` expects the route key percent-encoded in one path segment (`GET%20%2Fapi%2Fprofile`); the handler decodes it whether or not API Gateway already has. Confirm against the deployed API in T-009, and have the UI (T-008) use `encodeURIComponent`.
- Retiring a permission checks its uses through the `by-perm` GSI, which is eventually consistent: a grant made in the same second could be missed. The authorizer only ever loads grants of existing permissions (fail closed), so the effect is a dangling grant, not extra access. A later ticket could add a consistent re-check of role partitions.
- Deleting a role checks for members, then deletes; a member added in between is removed with the group by Cognito. Acceptable for an admin-only action; T-008's confirm dialog should name the role.

## Progress log

### 2026-12-09 (Claude, opus)
The earlier run had left no changes (no diff, ticket `todo`), so the work started from scratch. Dependencies T-001, T-002, T-003 are `done`; T-011 is `done`, so the usage-counting env and IAM are included.

Done:
- `api/src/handlers/admin.ts`: route table on the T-002 middleware, `auth: 'admin'` on every route and `require: 'admin'` for the whole handler; dependencies injected (`createHandler(deps)`), production clients created lazily.
  - permissions: list (with `roles`/`users`/`routes` usage counts from `by-perm` and the route requirements; the implicit `authenticated` is listed as reserved), create, describe, retire. Retire is refused with 409 `in_use` and the list of uses; `admin`/`authenticated` are refused for create and retire (`checkPermissionName`), `authenticated` also for describe (it has no item). Describing `admin` is allowed.
  - roles: list Cognito groups (all pages) with their grants; create (name + description); edit description; delete (409 `has_members`, always 409 `protected` for `admin`; grants and audit are written before `DeleteGroup`, so a failed Cognito call leaves a role with no permissions, never stale grants for a future group of the same name); set permissions (must exist, `authenticated` not grantable, `admin` role must keep `admin` → 409 `admin_floor`).
  - routes: `GetRoutes` (all pages) joined with requirements; `unmapped` for authorizer routes with no requirement; `stale` for requirements whose route no longer exists. Setting requirements: permissions must exist (`authenticated` allowed); `/api/admin/*` must keep `admin` (409 `admin_floor`), except clearing the requirement of an admin route that no longer exists; an empty list deletes the requirement.
  - audit: `GET /api/admin/audit?month=YYYY-MM&limit=&cursor=`, newest first, default the current UTC month, 50 per page (max 100), opaque cursor bound to the month.
  - Every change goes through `AuthzStore.writeWithAudit`. Grants and route requirements add a `ConditionCheck` that each permission used still exists, so a concurrent retire cancels the transaction (409 `conflict`). No-op changes write nothing.
- `api/src/lib/config.ts`: `apiId` (`API_ID`). `api/build.mjs`: `admin` bundle.
- New dependency `@aws-sdk/client-apigatewayv2` ^3.1186.0 (Apache-2.0, AWS SDK for JavaScript v3, same family as the existing clients), for `GetRoutes`.
- `infrastructure/api.yaml`: `AdminLogGroup`, `AdminRole`, `AdminFunction` (env `AUTHZ_TABLE`, `USER_POOL_ID`, `API_ID`, `USAGE_TABLE`), `AdminIntegration`, `AdminInvokePermission`, and the 12 routes, all `CUSTOM` with `JweAuthorizer`. `AdminRole`: Cognito `ListGroups`, `GetGroup`, `CreateGroup`, `UpdateGroup`, `DeleteGroup`, `ListUsersInGroup` on the user pool; `AuthzTable` `GetItem`, `Query`, `PutItem`, `UpdateItem`, `DeleteItem`, `ConditionCheckItem` on the table and its three named indexes; `dynamodb:UpdateItem` on `UsageTable`; `apigateway:GET` on `/apis/${HttpApi}/routes` and `/routes/*`; data-key KMS via DynamoDB only. No `*` actions or resources.
- `api/test/admin.test.ts` (35 tests; in-memory table that applies transactions and their conditions, stubbed Cognito and API Gateway): each endpoint, each refusal, validation, the audit entry (actor, action, target, before/after) and the single version bump in the same transaction for every change, no write on refusals and no-ops, pagination of Cognito, API Gateway and the audit log, the concurrent-retire conflict, and the Cognito failure on role delete.
- `api/test/routes.test.ts`: the admin table is in the consistency check (every admin route in `api.yaml` and in code, all with `auth`).
- `infrastructure/README.md`: the `api.yaml` row names the admin Lambda. `deploy.py` is unchanged: `authz-bootstrap` already maps every `/api/admin/*` route in `api.yaml` to `admin`.

Deviation, with reason (rule 5): `tests/python/test_deploy_bootstrap.py::test_issues_the_expected_commands` listed the exact set of items bootstrap puts, written when `api.yaml` had no admin routes. With the admin routes added, bootstrap correctly also puts their requirements, so the test failed. It now derives the admin routes from `api.yaml`, asserts there is at least `GET /api/admin/permissions`, and additionally checks that each is mapped to exactly `["admin"]`. This is stricter than before, not looser.

Verification:
- `npm --prefix api test`: 109 tests, 109 pass.
- `tools/ci.sh`: CI OK (prerequisites, venv, api deps/typecheck/tests/bundle, site deps/build, cfn-lint, 24 python tests).
- `tools/check.sh --area infrastructure --area tools`: OK. (`tools/check.sh --area site` fails for a reason unrelated to this ticket; see Follow-ups.)

Not verified (needs AWS, done by the human in T-009): the deployed IAM policies and `GetRoutes` against the real API, and how API Gateway passes a percent-encoded `{routeKey}`.
