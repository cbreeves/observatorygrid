---
id: T-033
title: Local seeding and token-verification settings
milestone: M5 Local infrastructure
status: done
depends: [T-032, T-029]
size: M
model: opus
human_input: none
---
# T-033: Local seeding and token-verification settings

## Goal
A fresh local stack is seeded with everything the app needs: tables, user pool and client, keys, secret, contact list, API routes, authorization data, feature flags, and the five local users. Signing in works end to end.

## Background
Design: `docs/design/local-infra.md` §3 (token verification settings, MFA fallback), §6 (seeded data and users), §2.1 (stack and fallbacks from T-031).

## Scope
1. **API settings:** optional `COGNITO_ISSUER` and `COGNITO_JWKS_URI` in `api/src/lib/config.ts`, used by `lib/cognito.ts` only when set. When unset, verification is exactly as today. Tests pin both cases, including that a token from another issuer is refused when unset.
2. **`local-infra/seed.py`** (idempotent, behind the guard):
   - tables from `tables.json`;
   - the Cognito pool and confidential client with secret (into the Secrets Manager emulator);
   - KMS keys (RSA JWE key, data key);
   - SES identity, configuration set and contact list;
   - an API Gateway API with the routes from the generated template (for `GetRoutes`).
   It then writes the resulting ids into `.generated/env.json`.
3. **Authorization seeds:** import the bootstrap constants from `infrastructure/deploy.py` (refactor them into module-level constants there if they aren't, without changing its behaviour, and keep its tests passing). Apply them, and add the roles and users of §6. Then every declared flag on for `everyone` (`seed.py --flags off` leaves them off).
4. **Users** as in §6:
   - password `Local-dev-1!`;
   - profiles created as the auth function would;
   - the admin's `mfaEnabled` set per §3's fallback if the emulator can't run TOTP;
   - the researcher's approved application and the applicant's pending one, written through the same table layout the API uses.
5. `up.sh` runs the seed when the stack is empty, and prints the users and passwords.
6. Tests: the config settings (API tests); seed idempotence, as far as it can be tested without Docker (the data it plans to write, from a dry-run mode).

## Acceptance criteria
- [x] After `local-infra/reset.sh`, signing in as each seeded user through `POST /api/auth/login` returns a token, and `GET /api/me` with it shows the seeded permissions and features.
- [x] Token verification in AWS is unchanged (tested).
- [x] `tools/ci.sh` passes.

## Verify
```bash
local-infra/reset.sh
tools/ci.sh
```

## Follow-ups
- T-034's smoke test can take over the ad-hoc check used here (sign in as each seeded user, admin through the TOTP challenge using `seed.totp()` and the secret in `.generated/seed-state.json`, then `GET /api/me`).
- `local-infra/README.md` (T-034) should list: SAM local's header-case gap and `sam_local.py`; that `env.json` carries the local-kms key ARNs; that the seed turns `researchers` on for everyone although the notice is `-draft`; `seed.py --dry-run`.
- Design §9's T-033 row still names `COGNITO_ISSUER`; §2.2 supersedes it (left as is: the design is not this ticket's to rewrite).

## Progress log

### 2026-12-09 — done
The earlier interrupted run had left no changes (clean worktree), so the work started from the ticket.

**What was done**
- **API settings** (`api/src/lib/config.ts`, `lib/cognito.ts`): optional `COGNITO_JWKS_URI`. When set, both verifiers use a `SimpleJwksCache` whose fetcher reads that URI (http allowed); when unset, `CognitoJwtVerifier.create(..., undefined)` is called, which is exactly the previous default. Issuer, client, `token_use`, expiry and signature checks are unchanged either way. New `api/test/cognito.test.ts` (7 tests, local key pair and local JWKS server, no AWS): unset → no custom cache, the verifier asks only for `https://cognito-idp.us-east-1.amazonaws.com/<pool>/.well-known/jwks.json`, never the local URI; set → keys come from the URI; in both cases tampered payload, re-signed with another key, wrong client, id-as-access (and access-as-id), expired, another pool's issuer, an emulator-style `http://` issuer, unsigned and unknown-kid tokens are refused.
- **`infrastructure/deploy.py`**: bootstrap data moved to module level (`BOOTSTRAP_PERMISSIONS`, `BOOTSTRAP_GRANTS`, `api_route_keys()`, `bootstrap_route_requirements()`, `bootstrap_authz_items()`); `step_authz_bootstrap` uses them. Behaviour unchanged: the existing 12 bootstrap tests pass, and a side-by-side run of the old and new step against a stub produced the identical 42 items in the same order. No step changed, so `infrastructure/README.md` needs no update (rule 6).
- **`local-infra/seed.py`** (new): idempotent, guard-checked before any SDK call. Tables from `tables.json`; Cognito pool (identity.yaml's settings Moto supports) + confidential client + secret in Secrets Manager; KMS RSA JWE key and data key with their aliases (local-kms); SES identity, configuration set, contact list with the `updates` topic (OPT_OUT); HTTP API with all 52 routes and the authorizer. Authorization seeds = `deploy.bootstrap_authz_items()` (actor `local-seed`) + `ROLE#reviewer → researchers:review`; groups admin, researcher, reviewer; every declared flag `everyone` (`--flags off`: none written). Five users per §6 (password `Local-dev-1!`), profiles via the same UpdateItem as `upsertProfileFromSignIn` (minus `lastSignInAt`), the admin with **real TOTP MFA** (Moto runs it, design §2.2, so the `mfaEnabled` fallback isn't used; the secret is printed and kept in the gitignored `.generated/seed-state.json`), the researcher's approved application + decision record, the applicant's pending application + `OPEN` marker, in the researcher routes' layout. Writes the pool/client ids, secret ARN, API id, JWKS URI and KMS key ARNs into `.generated/env.json`, then prints the users. `--dry-run` prints the plan with no SDK and no network.
- **`up.sh`** runs the seed after generating (the stack is always empty there, since up starts the emulators from nothing; a rerun on a seeded stack creates nothing), accepts `--flags off`, and starts SAM through `sam_local.py`.
- **Tests:** `tests/python/test_local_seed.py` (20 tests: plan = deploy bootstrap + reviewer grant, put-if-absent everywhere, flags on/off, users/roles/password policy, profile expression matches `profiles.ts`, application item layout and form validity, deterministic plan, env.json updates pass the guard, dry-run without boto3, real run refuses outside the local env); 1 new guard test.

**Deviations (and why)**
- **No `COGNITO_ISSUER`.** The ticket asks for it, but design §2.2 (T-031's result) says it is unnecessary with Moto (tokens carry the AWS-form issuer) and that T-033 should leave it out rather than add an unused setting. Followed the design; the "another issuer is refused when unset" test is there (and also when set).
- **Three local-infra fixes found by running the stack** (needed for the acceptance criterion, all inside `local-infra/`, no API change):
  1. *SAM local passes HTTP API request headers in their original case* (`X-Og-Request`), while API Gateway lower-cases them; every CSRF route and the authorizer's `authorization` lookup failed. New `local-infra/sam_local.py` runs SAM CLI with its payload-2.0 header builder wrapped to lower-case names.
  2. *SAM applies `env.json` only to variables the template declares*, so `COGNITO_JWKS_URI` written only by the seed never reached the functions, and verification fell back to the default `https://cognito-idp.us-east-1.amazonaws.com/<local pool>/.well-known/jwks.json`. **During that one test run, the local Lambda containers made unauthenticated public GETs to that AWS URL (404s; no credentials, no account involved, nothing changed).** Fixed: `generate.py` now declares `COGNITO_JWKS_URI` (local placeholder) for every function with `USER_POOL_ID`, and `guard.py --env-json` refuses an env.json where such a function lacks a local `COGNITO_JWKS_URI`, so this can't silently happen again (tested). After the fix, the SAM log of the verify run contains no `amazonaws.com` request.
  3. *JWE `kid` mismatch:* in AWS `JWE_KEY_ID` is the key ARN, so the expected `kid` is the key id; T-032's generator put the alias there. The seed now writes the local-kms key ARNs into env.json (as `!GetAtt Key.Arn` does in AWS).
- The `researchers` flag is seeded `everyone` although `RESEARCHER_NOTICE_VERSION` is `2026-12-draft` (the admin API would refuse that); the ticket asks for every flag on. The seed prints a note saying so.
- Moto has no `GetAuthorizers`; the seed finds the authorizer id from existing routes instead.
- Design §6's admin row updated to "real TOTP MFA on" (one table cell).
- Synthetic Lambda metrics (design §6) are T-034's scope and not seeded here.

**Verification**
- `local-infra/reset.sh` (Docker available in this session): emulators up, seed created all tables, pool, client, secret, groups, keys, SES, API + 52 routes, 45 authz/flag items, 5 users, admin TOTP, 2 applications; SAM on :3000. A second seed run on the same stack: "nothing new (already seeded)", item counts unchanged (Authz 46, Profile 5, Applications 4).
- Against the running stack: `POST /api/auth/login` returned 200 + token for all five users (admin through `POST /api/auth/mfa/challenge` with a real TOTP code); `GET /api/me` with each token → 200 with: admin `[admin, authenticated, researchers:review, usage:read]`, reviewer `[authenticated, researchers:review]`, researcher `[authenticated, researcher]`, applicant and user `[authenticated]`; features `[researchers, usage-counting]` for all. Also `GET /api/researcher/application`: applicant `pending`, researcher `approved`; reviewer's `GET /api/researcher-applications` lists the pending one. Stack stopped afterwards (`down.sh`).
- `tools/ci.sh`: CI OK (API 338 tests pass, Python 72 tests pass, cfn-lint, builds).

