---
id: T-031
title: Local emulator compatibility spike
milestone: M5 Local infrastructure
status: done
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
- [x] Spike scripts in `local-infra/spike/`, runnable with Docker.
- [x] Compatibility matrix and recommendation in the design doc, with pinned versions.
- [x] `tools/ci.sh` passes (spike scripts are not part of it).

## Verify
```bash
local-infra/spike/run.sh   # runs every spike script against every candidate; prints the matrix
tools/ci.sh
```

## Follow-ups
- T-032, T-033 and T-034 were written before the spike, so their texts don't match `docs/design/local-infra.md` §2.2 yet. T-032's compose file needs Moto (`MOTO_COGNITO_IDP_USER_POOL_ENABLE_TOTP=true`), local-kms and the gap shim; there is no persistent volume. T-033 implements only `COGNITO_JWKS_URI`, through a custom JWKS fetcher, not `COGNITO_ISSUER`; it seeds real TOTP for the admin instead of the `mfaEnabled` fallback, and writes Moto's random pool and client ids into the SAM env. T-034's `mail.sh` reads Moto's `/moto-api/data.json`. A human should update those tickets.
- `docs/design/local-infra.md` §8 still says the Docker socket is refused; T-030 fixed that.
- In ticket worktrees `tools/.venv` is a symlink, which the `.gitignore` pattern `tools/.venv/` (directory-only) doesn't match, so it shows as untracked. `tools/.venv` without the slash would match both.

## Progress log
- 2026-12-09 (opus). The earlier interrupted run had left no changes, so started from a clean branch. T-030 is `done`, and Docker works for this user.
  - Added `local-infra/spike/`: `run.sh` (starts pinned images on 127.0.0.1, runs every script against every candidate, prints the matrix to `build/spike/matrix.md`), `lib.mjs` (SDK from `api/node_modules`, a localhost-only request guard, result recording, TOTP), one script per service (`cognito`, `kms`, `dynamodb`, `sesv2`, `cloudwatch`, `apigatewayv2`, `secretsmanager`) with arguments copied from `api/src`, `matrix.mjs`, `moto_gap_shim.py` (prototype fallback), and a README.
  - Tested `motoserver/moto:5.2.7`, `jagregory/cognito-local:5.3.0`, `nsmithuk/local-kms:3.11.7` and `amazon/dynamodb-local:3.3.2` (SDK 3.1186–3.1187, aws-jwt-verify 5.2.1). Results are in the design doc as §2.1 (matrix) and §2.2 (recommended stack with digest-pinned images, fallbacks, consequences); §2's table, §3, §6 (persistence) and the §10 answers are updated.
  - Key findings:
    - Moto's KMS can't decrypt real RSA-OAEP, so KMS uses local-kms (passes all checks).
    - Moto runs the whole Cognito TOTP flow with real codes. cognito-local can't do the MFA challenge, `AdminSetUserMFAPreference` or global sign-out, and `CognitoJwtVerifier` rejects its pool ids.
    - Moto lacks `RevokeToken` and `ResendConfirmationCode` and returns HTTP 500 for p50 in `GetMetricData`. The shim fills all three, and everything passes through it.
    - `aws-jwt-verify` refuses `http://` JWKS URIs, so `COGNITO_JWKS_URI` needs a custom fetcher, which was tested; `COGNITO_ISSUER` isn't needed with Moto.
    - DynamoDB gives identical results on Moto and DynamoDB Local (§10.1: not needed). LocalStack isn't needed (§10.2).
    - Moto loses its state on restart (tested), so §6 persistence can't hold.
  - Nothing essential works nowhere, and no fallback adds a handler code path, so the ticket isn't blocked.
  - Verification: `local-infra/spike/run.sh` → exit 0; totals: Cognito moto 39/5/3, moto+shim 40/6/1, cognito-local 33/3/11 (works/partly/fails); KMS moto 9/1/2, local-kms 12/0/0; DynamoDB 17/0/0 on all three; SES moto 9/1/1, the one failure being `GetContact`, which the API doesn't use; CloudWatch moto 3/0/2, moto+shim 4/1/0; API Gateway 4/0/0; Secrets Manager 3/0/0. The remaining moto+shim Cognito failure is the expected "default fetcher refuses http" check. `tools/ci.sh` → CI OK.
  - Deviations: added a "moto+shim" candidate (not in the ticket) to prove the proposed fallback, plus diagnostic checks beyond the API's own calls (seeding calls, KMS aliases, `GetContact`); persistence was checked by hand (`docker restart` of Moto and local-kms), not in `run.sh`. No AWS access, no new dependencies (the spike uses the API's installed packages and the Python standard library).
