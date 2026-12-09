---
id: T-003
title: Authorizer enforces route permissions
milestone: M1 Authorization
status: todo
depends: [T-001]
size: M
model: opus
human_input: none
---
# T-003: Authorizer enforces route permissions

## Goal
The JWE authorizer decides, per route, whether the caller's effective permissions satisfy the route's requirements. It rejects tokens issued before a user's `tokensValidAfter`, and requires MFA for `admin`. It passes the effective permissions to handlers.

## Background
Design: `docs/design/authorization.md` §4 (all subsections), §3 (safety rules), §11 decision 2 (MFA for admin). **Deploy coupling:** once this is deployed, unmapped routes, including `/api/profile`, are denied until the bootstrap step (T-004) seeds the mappings. This ticket must not be deployed on its own; T-009 deploys both together. Say so in the Progress log.

## Scope
1. `api/src/handlers/authorizer.ts`, after the existing JWE and token checks:
   - `loadUser(sub)`; deny if the token's `iat` < `tokensValidAfter`;
   - effective permissions from direct grants and the role grants of `cognito:groups`;
   - `isAllowed(event.routeKey, ...)` from `lib/authz.ts` (fail-closed, admin floor);
   - if the route requires `admin`: read the caller's `mfaEnabled` from the profile table (`GetItem` with a projection) and deny without it;
   - allow with context `{ sub, username, permissions }` (space-separated), dropping today's `scope`.
   - Each denial logs one line with a reason code (`stale_token`, `no_requirement`, `missing_permission`, `admin_needs_mfa`, `invalid_token`), the route key and `sub` if known. Never the token.
2. `infrastructure/api.yaml`:
   - authorizer env `AUTHZ_TABLE`, `PROFILE_TABLE`;
   - `AuthorizerRole`: `dynamodb:GetItem`/`Query` on `AuthzTable` only, plus `GetItem` on `ProfileTable` limited by `dynamodb:Attributes` to `sub` and `mfaEnabled` (`dynamodb:Select: SPECIFIC_ATTRIBUTES`), and KMS via DynamoDB for the data key, as the other roles have;
   - `AuthorizerCacheSeconds`' description: if it is ever above 0, `$context.routeKey` must be added to the identity sources (§4.2).
3. Tests (`api/test/authorizer.test.ts`, KMS, Cognito verification and DynamoDB stubbed), one per rule:
   - stale token denied, fresh token allowed;
   - unmapped route denied;
   - admin route denied without `admin` even when mapped to `authenticated`;
   - admin denied without MFA;
   - group grants and direct grants each sufficient;
   - several requirements all needed;
   - the context carries `permissions`;
   - each reason code logged.

## Out of scope
Seeding data (T-004), the admin API (T-005), and the site (T-007).

## Acceptance criteria
- [ ] Every rule in Scope 1 implemented and tested.
- [ ] IAM exactly as in Scope 2; nothing broader.
- [ ] The deploy coupling is noted in the Progress log.
- [ ] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test
tools/ci.sh
```

## Follow-ups
-

## Progress log
