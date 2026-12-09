---
id: T-033
title: Local seeding and token-verification settings
milestone: M5 Local infrastructure
status: todo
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
- [ ] After `local-infra/reset.sh`, signing in as each seeded user through `POST /api/auth/login` returns a token, and `GET /api/me` with it shows the seeded permissions and features.
- [ ] Token verification in AWS is unchanged (tested).
- [ ] `tools/ci.sh` passes.

## Verify
```bash
local-infra/reset.sh
tools/ci.sh
```

## Follow-ups
-

## Progress log
