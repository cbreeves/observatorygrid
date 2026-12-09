---
id: T-003
title: Authorizer enforces route permissions
milestone: M1 Authorization
status: done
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
- [x] Every rule in Scope 1 implemented and tested.
- [x] IAM exactly as in Scope 2; nothing broader.
- [x] The deploy coupling is noted in the Progress log.
- [x] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test
tools/ci.sh
```

## Follow-ups
- `tools/check.sh` "site typecheck" step runs `npm --prefix site exec -- tsc -b` from the repo root, so it fails with `TS6053: File '<repo>/tsconfig.json' not found` (pre-existing, unrelated to this ticket; `tools/ci.sh` is unaffected because it builds the site through `npm --prefix site run build`). Fix: run `tsc -b` with `-p site` or from `site/`.
- Consider tightening `ReadMfaStatusOnly` with `Null: {dynamodb:Attributes: false}` so a GetItem without a projection cannot match `ForAllValues` vacuously; verify against AWS behaviour before relying on it (needs a deployed check, T-009).

## Progress log

### 2026-12-09
- No earlier work was on the branch (the interrupted run left no changes), so this run started from scratch. T-001 is `done`.
- `api/src/handlers/authorizer.ts`: after the JWE and Cognito checks, the handler reads `loadUser(sub)` and the cached `AuthzStore` snapshot in parallel. It denies if `iat < tokensValidAfter`. It computes effective permissions (`authenticated` + direct grants + role grants of `cognito:groups`) and applies `isAllowed` (fail closed, admin floor). If the route is under `/api/admin` or lists `admin`, it reads `mfaEnabled` from the profile table (GetItem projecting `sub, mfaEnabled`) and denies without it. On success the context is `{ sub, username, permissions }` (space-separated, sorted); `scope` is gone. Each denial logs one JSON line `{ reason, routeKey, sub? , detail? }`, where `detail` is only an error name or "malformed header"/"no bearer token" and never the token. The handler is built by `createHandler(deps)` so tests inject `verify`, the store's DocClient, the MFA reader and the logger.
- `infrastructure/api.yaml`: the authorizer gets env `AUTHZ_TABLE` and `PROFILE_TABLE`. New `AuthorizerRole` statements: `ReadAuthorizationData` (`dynamodb:GetItem`, `dynamodb:Query` on `AuthzTable` and its `by-perm` index only, which the snapshot loader queries), `ReadMfaStatusOnly` (`dynamodb:GetItem` on `ProfileTable` with `ForAllValues:StringEquals dynamodb:Attributes [sub, mfaEnabled]` and `StringEqualsIfExists dynamodb:Select SPECIFIC_ATTRIBUTES`), and `TableEncryptionViaDynamoDB` (the same data-key statement the other roles have, restricted by `kms:ViaService` to DynamoDB). The `AuthorizerCacheSeconds` description now says `$context.routeKey` must join the identity sources if it is ever above 0 (§4.2). No wildcards, nothing broader.
- `infrastructure/README.md`: the "How sign-in works" note describes the enforcement, the fail-closed effect before seeding, and the cache/identity-source rule. Deploy steps are unchanged, so `deploy.py` is unchanged (rule 6).
- Tests: `api/test/authorizer.test.ts` (16 tests) uses a real `AuthzStore` over an in-memory DynamoDB stub, with verification and the MFA read stubbed and no AWS calls. It covers stale vs fresh tokens (including the boundary and a missing user record); an unmapped route; an admin route mapped to `authenticated`; admin without/with MFA (including a non-admin route requiring `admin`); group and direct grants each sufficient; several requirements all needed; context `permissions` without `scope`; every reason code logged once; missing, malformed and invalid tokens never logged; DynamoDB and MFA-read failures denying; and `readMfaEnabled`'s exact projection.
- Deviation: added the reason code `authz_unavailable` for DynamoDB/profile read failures (fail closed). They fit none of the five listed codes, and logging them as `invalid_token` would mislead.
- Installed `api/node_modules` with `npm --prefix api ci`; the worktree had none.
- Verify: `npm --prefix api test` → 60 pass, 0 fail. `tools/ci.sh` → CI OK (all steps ok). `tools/check.sh --area infrastructure` → ok (cfn-lint clean).
- **Deploy coupling: do not deploy this on its own.** Once deployed, every unmapped route, `/api/profile` and `/api/me` included, is denied until the bootstrap step (T-004) seeds the route requirements and the admin grant. T-009 deploys `api` and then `authz-bootstrap` together, in one sitting. The IAM conditions on `ProfileTable` (`dynamodb:Attributes`/`Select`) can only be confirmed against AWS during that deployment.
