---
id: T-031
title: Local emulator compatibility spike
milestone: M5 Local infrastructure
status: todo
depends: [T-030]
size: M
model: opus
human_input: none
---
# T-031: Local emulator compatibility spike

## Goal
Know, by testing rather than by reading documentation, which local emulators can serve each AWS SDK command the API uses, and choose the local stack.

## Background
Design: `docs/design/local-infra.md` §2 (the services), §3 (Cognito risk and fallbacks), §10 (DynamoDB Local licence, LocalStack). Commands in use (2026-12-09): run `grep -rhoE "new [A-Z][A-Za-z]+Command" api/src | sort -u` for the current list, which may have grown.

## Scope
1. In `local-infra/spike/` (kept, as the record), a script per service that runs each command our code uses, with the arguments our code uses (copied from the handlers), against each candidate in Docker:
   - **Moto server** (Apache-2.0): all services;
   - **cognito-local** (MIT): Cognito;
   - **local-kms** (MIT): KMS;
   - **DynamoDB Local:** DynamoDB.
2. Musts to test explicitly:
   - **Cognito:** `ADMIN_USER_PASSWORD_AUTH` with `SECRET_HASH`; `REFRESH_TOKEN_AUTH`; the TOTP challenge and `AdminRespondToAuthChallenge`; `cognito:groups` in access tokens; a JWKS URL that `aws-jwt-verify` can verify against (with `COGNITO_ISSUER`/`COGNITO_JWKS_URI` as in §3);
   - **KMS:** RSA-2048 `ENCRYPT_DECRYPT` key with `GetPublicKey`, and `Decrypt` with `RSAES_OAEP_SHA_256` of a CEK encrypted locally by `lib/jwe.ts`; symmetric `Encrypt`/`Decrypt` with encryption context;
   - **DynamoDB:** `TransactWriteItems` with conditions, sparse GSIs, and `ADD` updates;
   - **SES v2:** `SendEmail` with a configuration set, contact lists, and reading captured mail back;
   - **CloudWatch:** `GetMetricData` with p50 for data seeded by `PutMetricData` in the `AWS/Lambda` namespace;
   - **API Gateway v2:** `GetRoutes`;
   - **Secrets Manager:** `GetSecretValue`.
   The AWS SDK must reach each emulator through `AWS_ENDPOINT_URL_<SERVICE>`.
3. Results go into `docs/design/local-infra.md` as a new §2.1 compatibility matrix: command × candidate → works / partly (how) / fails, with the versions tested. Then a recommended stack, the fallbacks taken (§3), and the image versions to pin. Answer §10's two questions with evidence.
4. If something essential works nowhere (for example the TOTP challenge, or RSA-OAEP), say so with the evidence, propose the narrowest fallback, and set the ticket `blocked` if the fallback would need a code path the design doesn't allow.

## Out of scope
Building the local setup (T-032 onwards).

## Acceptance criteria
- [ ] Spike scripts in `local-infra/spike/`, runnable with Docker.
- [ ] Compatibility matrix and recommendation in the design doc, with pinned versions.
- [ ] `tools/ci.sh` passes (spike scripts are not part of it).

## Verify
```bash
local-infra/spike/run.sh   # runs every spike script against every candidate; prints the matrix
tools/ci.sh
```

## Follow-ups
-

## Progress log
