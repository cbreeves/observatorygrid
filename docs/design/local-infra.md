# Local infrastructure

Status: **draft** (2026-12-09). Tickets T-030–T-035. Everything lives in `local-infra/`. `infrastructure/` is only read: its templates are the source the local setup is generated from, so the two can't drift.

## 1. Goal

Run the whole app on one machine: the site, the API with its authorizer, sign-in, the admin UI, researcher applications, usage counting and feature flags. Use seeded users and data, with no AWS account, no credentials, and nothing sent outside the machine. One command starts it, one stops it, and one resets it to a clean seeded state.

## 2. What can be simulated, and what can't

The API calls 7 AWS services through 41 distinct SDK commands (2026-12-09), plus `aws-jwt-verify` for Cognito tokens. Each needs a local stand-in. T-031 tested every one of them against the candidate emulators (§2.1).

| AWS piece | Local stand-in | Fidelity |
| --- | --- | --- |
| Lambda functions | SAM CLI `sam local start-api`: each invocation runs in the official Lambda Node.js 24 container | high: same runtime and bundle (`api/dist/*`) |
| HTTP API, routes, Lambda authorizer (REQUEST, simple responses) | SAM CLI's local API Gateway, from a SAM template generated from `api.yaml` (§4) | high for routing and the authorizer. **No** throttling (`RouteSettings`), no authorizer caching, no access logs |
| DynamoDB (tables, GSIs, transactions) | Moto (§2.1) | high: every call we make behaves as in AWS. **TTL never deletes**; our code enforces expiry itself, so behaviour is the same |
| Cognito user pool (sign-up, admin sign-in, refresh, groups, users, TOTP MFA) | Moto behind the gap shim (§2.1) | **good**: sign-in, refresh, groups and the whole TOTP flow work. Codes and `SECRET_HASH` aren't checked, tokens aren't revoked; see §2.1 and §3 |
| KMS (RSA-OAEP JWE key, symmetric data key, encryption context) | local-kms (§2.1) | high: real RSA-OAEP and encryption context. Moto can't be used: its RSA `Decrypt` isn't real RSA |
| Secrets Manager (client secret) | Moto | high |
| SES v2 (decision emails, contact list) | Moto; **mail is captured, never sent**, and a local mailbox command shows it | high for what we use |
| CloudWatch `GetMetricData` (Usage tab, Lambda metrics) | Moto behind the gap shim, with **synthetic Lambda metrics** seeded so the charts have data | the API path is real; the numbers are made up, and p50 is answered with the average (§2.1) |
| API Gateway `GetRoutes` (admin Routes tab) | Moto, with an API and routes created from `api.yaml` | high |
| CloudFront + S3 site hosting, the viewer-request function | the Vite dev server: SPA routing, `/api/*` proxied to SAM, and the **same security headers (CSP)** read from `hosting.yaml` | medium: no edge, no caching, but the same CSP, so violations show up locally |
| **IAM** | **not evaluated.** Emulators accept any credentials | **none.** A missing or too-broad IAM permission only shows up in AWS. The least-privilege rules still rely on review and on cfn-lint |
| **Social sign-in** (Google, Facebook, Apple), hosted UI | **not simulated.** Locally the providers list is empty | none |
| Route 53, ACM, CloudFront edge | not needed locally | — |

So the honest answer: **the whole app runs locally**, with three things that can only be trusted in AWS: IAM, social sign-in, and anything edge-related (throttles, caching, headers set by CloudFront rather than the app).

### 2.1 Emulator compatibility (T-031, tested 2026-12-09)

**Method.** `local-infra/spike/run.sh` starts each candidate in Docker and runs one script per service. Each script makes the calls our code makes, with the arguments copied from `api/src`, through the API's own SDK clients created as the API creates them (`new XClient({})`), so each request reaches the emulator only through `AWS_ENDPOINT_URL_<SERVICE>`. A guard refuses any request not addressed to localhost; none was refused, so every client honours its variable. Run it again to reproduce the detailed matrix (`build/spike/matrix.md`, about 100 rows).

**Tested versions.** `motoserver/moto:5.2.7` (Apache-2.0), `jagregory/cognito-local:5.3.0` (MIT), `nsmithuk/local-kms:3.11.7` (MIT), `amazon/dynamodb-local:3.3.2` (Amazon DynamoDB Local License Agreement). AWS SDK for JavaScript 3.1186.0–3.1187.0 (the API's lockfile), `aws-jwt-verify` 5.2.1, Node.js 24.24.0. "Moto + shim" is Moto behind `moto_gap_shim.py`, the fallback proposed below.

#### Cognito

| Command or check (as our code uses it) | Moto | Moto + shim | cognito-local |
| --- | --- | --- | --- |
| `AdminInitiateAuth` `ADMIN_USER_PASSWORD_AUTH` with `SECRET_HASH` | works; a wrong `SECRET_HASH` is **not** refused | same | works; wrong `SECRET_HASH` not refused; a wrong password gives `InvalidPasswordException`, not `NotAuthorizedException` |
| `AdminInitiateAuth` `REFRESH_TOKEN_AUTH` (`SECRET_HASH` of the Cognito username) | works, groups kept | works | works |
| `AssociateSoftwareToken`, `VerifySoftwareToken` | works: real RFC 6238 check with `MOTO_COGNITO_IDP_USER_POOL_ENABLE_TOTP=true`; one fixed secret for every user | works | works |
| `AdminSetUserMFAPreference` | works (`UserMFASettingList` shows `SOFTWARE_TOKEN_MFA`) | works | **fails**: unsupported |
| sign-in with MFA on → `SOFTWARE_TOKEN_MFA` challenge | **partly**: challenge and `Session`, but no `ChallengeParameters.USER_ID_FOR_SRP`; our code falls back to the email, which Moto accepts | same | **fails**: no challenge, tokens issued directly |
| `AdminRespondToAuthChallenge` `SOFTWARE_TOKEN_MFA` | works; a wrong code → `CodeMismatchException` | works | **fails** (no challenge) |
| `RevokeToken` | **fails**: not implemented, HTTP 500 | **partly**: succeeds, token not revoked | works |
| `AdminUserGlobalSignOut` | **partly**: succeeds, but with the Cognito username (what our code passes) refresh tokens keep working (Moto files them under the sign-in name) | same | **fails**: unsupported |
| `SignUp` | works | works | works |
| `ResendConfirmationCode` | **fails**: not implemented, HTTP 500 | works (answered by the shim) | **fails**: unsupported |
| `ConfirmSignUp` | **partly**: any code confirms | same | works (code in the container log) |
| `ForgotPassword` | **partly**: no `UserNotFoundException` for unknown users (our code answers the same either way) | same | works |
| `ConfirmForgotPassword` | **partly**: any code accepted | same | works |
| `AdminGetUser`, `ListUsers` (`email ^= "…"`, `sub = "…"`), `AdminDeleteUser`, `DescribeUserPoolClient` | works | works | works |
| `CreateGroup`, `UpdateGroup`, `DeleteGroup`, `GetGroup`, `ListGroups`, `ListUsersInGroup`, `AdminListGroupsForUser`, `AdminAddUserToGroup`, `AdminRemoveUserFromGroup` | works | works | works |
| access token: `sub`, `username`, `client_id`, `token_use`, `cognito:groups` | works | works | works |
| id token: `email`, `email_verified`, `given_name`, `family_name` | works when the client has `ReadAttributes` (as `identity.yaml` sets) | works | **partly**: no names |
| user pool id | `us-east-1_<32 hex>`: accepted by `CognitoJwtVerifier` | same | `local_<id>`: **rejected** by `CognitoJwtVerifier.create()` |
| token issuer | `https://cognito-idp.us-east-1.amazonaws.com/<pool>` (the AWS form) | same | `http://0.0.0.0:9229/<pool>` |
| JWKS at `<endpoint>/<pool>/.well-known/jwks.json` | works | works | works |
| `aws-jwt-verify` with an `http://` JWKS URI and its default fetcher | **fails**: "Protocol http: not supported" (it fetches only https) | same | same |
| `CognitoJwtVerifier` (today's code) + a JWKS cache whose fetcher reads `COGNITO_JWKS_URI` | works | works | **fails** (pool id) |
| `JwtVerifier` with `COGNITO_ISSUER` + `COGNITO_JWKS_URI` and that fetcher | works | works | works |
| verification failure paths: tampered payload, re-signed with another key, wrong client, id token as access token, expired | all refused | all refused | all refused |

#### KMS

| Command or check | Moto | local-kms |
| --- | --- | --- |
| `CreateKey` RSA_2048 `ENCRYPT_DECRYPT`, symmetric; `CreateAlias` (seeding) | works | works |
| `GetPublicKey`: RSA-2048 SPKI DER | works; `KeyId` returned as a bare id, not an ARN (`kidFor()` handles both) | works |
| `Decrypt` `RSAES_OAEP_SHA_256` of a CEK wrapped locally by `lib/jwe.ts` | **fails**: `InvalidCiphertextException`. Moto's RSA "encryption" is its own envelope (a 96-byte ciphertext, not a 256-byte RSA block), so it can't decrypt real RSA-OAEP | works |
| `Encrypt`/`Decrypt` symmetric with `EncryptionContext`; wrong context refused | works | works |
| `GetPublicKey`/`Decrypt`/`Encrypt` with `KeyId` = `alias/…` | **fails** (RSA part) | works |

#### DynamoDB

All 17 checks give the same result on Moto, Moto + shim and DynamoDB Local: **works** everywhere. They cover: the five tables with their GSIs (`KEYS_ONLY`, `INCLUDE`); `Put` with `attribute_not_exists`; `Get`; `Delete`; `Update` with `ADD attempts :one`, a condition and `ALL_NEW` (and `ConditionalCheckFailedException` when it fails); counter `ADD` that creates the item; sparse GSIs (`by-sub`, `audit-by-target`); `begins_with` on the `by-perm` GSI with the `INCLUDE` projection applied; `TransactWriteItems` with conditional `Put`s, `ADD` and a nested-path condition (`#resubmission.#option`); a failed condition cancelling the whole transaction (`TransactionCanceledException`, `CancellationReasons[0].Code = ConditionalCheckFailed`); `Query` paging with `ExclusiveStartKey`.

#### SES v2, CloudWatch, API Gateway v2, Secrets Manager (Moto only)

| Command or check | Moto | Moto + shim |
| --- | --- | --- |
| SES `CreateEmailIdentity`, `CreateConfigurationSet`, `CreateContactList` (seeding) | works | works |
| SES `SendEmail` with `ConfigurationSetName`, simple UTF-8 content | works; an unknown configuration set is **not** refused | same |
| captured mail read back | works: `GET /moto-api/data.json`, under `ses.Message` | works |
| SES `UpdateContact` (missing → `NotFoundException`, existing → `OPT_OUT`), `CreateContact` (`OPT_IN`), `DeleteContact` | works | works |
| SES `GetContact` (not used by the API) | fails: the SDK can't parse Moto's timestamp | same |
| CloudWatch `PutMetricData` into `AWS/Lambda` with past timestamps (seeding) | works | works |
| CloudWatch `GetMetricData` `Sum`, `Average`, `Maximum`, aligned to the period | works | works |
| CloudWatch `GetMetricData` `p50` (the Usage tab query) | **fails**: Moto has no percentiles and fails with HTTP 500 | **partly**: answered with the average |
| API Gateway v2 `CreateApi`, `CreateAuthorizer`, `CreateRoute` (seeding); `GetRoutes` with `MaxResults: '100'` and paging | works | works |
| Secrets Manager `CreateSecret` (seeding), `GetSecretValue` by ARN, unknown → `ResourceNotFoundException` | works | works |

#### State across restarts (tested by restarting the containers)

- **Moto keeps everything in memory**: after `docker restart` a created secret was gone. It has no persistence setting.
- **local-kms** with a volume on `/data` kept its key after restart.
- DynamoDB Local (`-dbPath`) and cognito-local persist by design; not tested, since neither is recommended.

### 2.2 Recommended stack

| Container | Image (pin by digest) | Serves |
| --- | --- | --- |
| Moto | `motoserver/moto:5.2.7@sha256:9d6a02f85c40484818cece7a5f54cb27ca4a5eabcfe395c8da1462dcd4997219`, with `MOTO_COGNITO_IDP_USER_POOL_ENABLE_TOTP=true` | Cognito, DynamoDB, SES v2, CloudWatch, API Gateway v2, Secrets Manager |
| Moto gap shim | `local-infra/` Python (standard library), about 100 lines, prototyped in `local-infra/spike/moto_gap_shim.py`. It can run in the Moto image (it has Python 3.13), so no extra image | the endpoint every `AWS_ENDPOINT_URL_*` for a Moto service points at; forwards to Moto |
| local-kms | `nsmithuk/local-kms:3.11.7@sha256:360d7377b6f3687c89a622236791e4fa3f7316366267b437829edbdfa8a5fc60` | KMS |

Not chosen: **cognito-local** (it can't run the MFA challenge or `AdminSetUserMFAPreference` or `AdminUserGlobalSignOut`, and `CognitoJwtVerifier` rejects its pool ids); **DynamoDB Local** (no difference from Moto in anything we use; §10); **Moto for KMS** (no real RSA).

**The shim** fills Moto's three gaps without touching the API code (the endpoint variables just point at it):
- Cognito `RevokeToken`: answers success. Without it, sign-out (`logout`) and the step-up password check (`stepUp`) fail with 500. Locally the refresh token is not actually revoked; the session record is still deleted, so signing out works.
- Cognito `ResendConfirmationCode`: answers success with a masked destination. Moto confirms sign-ups with any code, so nothing is lost.
- CloudWatch `GetMetricData`: any `pNN` statistic becomes `Average` before Moto sees it. The metrics are synthetic anyway.

**Fallbacks taken (§3):**
- **Token verification.** With Moto only the JWKS location differs: tokens carry the AWS-form issuer and a valid pool id, so today's `CognitoJwtVerifier` checks (issuer, client, `token_use`) stay. But `aws-jwt-verify` fetches only `https://` URLs, so `COGNITO_JWKS_URI` can't simply be passed as a URI. T-033 implements it in `lib/cognito.ts` as a `SimpleJwksCache` whose fetcher reads that URI (the pattern that passed above). When the setting is absent, no custom cache is created and behaviour is exactly today's. `COGNITO_ISSUER` turned out unnecessary with Moto; T-033 should leave it out rather than add an unused setting. Tests must cover the failure paths listed above.
- **MFA.** No fallback needed: the whole TOTP flow runs on Moto, with real codes. Moto gives every user the same TOTP secret (returned by `AssociateSoftwareToken`), so the seed can enable real MFA on the admin and print the secret for an authenticator app. The `mfaEnabled`-only fallback isn't needed.
- No essential call works nowhere, and none of the fallbacks adds a code path to the handlers, so nothing here blocks.

**What local can't catch** (add to the README's list): a wrong `SECRET_HASH`, wrong confirmation or reset codes, unknown-user errors from `ForgotPassword`, token revocation and global sign-out, an unknown SES configuration set, and real percentiles. Unit tests and AWS remain the check for these.

**Consequences for later sections (T-032 to T-034):**
- §6 *Persistence* can't hold with Moto: its state is lost when the container stops. `up.sh` seeds every time; `down.sh` loses everything created at runtime (sign-ups, applications); `reset.sh` is a restart. Don't give local-kms a volume either, or its keys outlive the data they encrypted.
- Moto's pool and client ids are random on every start, so the seed must write them into the SAM environment (or try `MOTO_COGNITO_IDP_USER_POOL_ID_STRATEGY`/`…_CLIENT_ID_STRATEGY=HASH`, untested). KMS keys can use stable aliases (`JWE_KEY_ID=alias/…` works on local-kms).
- §6 `mail.sh` reads `GET /moto-api/data.json` (`ses.Message`). Moto sends no Cognito codes, so there are no verification emails to show; locally any 6-digit code confirms.

## 3. Cognito is the risk

No emulator from AWS exists for Cognito. Our auth function depends on specific calls:
- `AdminInitiateAuth` with `ADMIN_USER_PASSWORD_AUTH` and `SECRET_HASH`, and `REFRESH_TOKEN_AUTH`;
- the TOTP MFA challenge (`AdminRespondToAuthChallenge`, `AssociateSoftwareToken`, `VerifySoftwareToken`);
- `RevokeToken`, `AdminUserGlobalSignOut`;
- access tokens carrying `cognito:groups`, signed with keys served from a JWKS URL.

T-031 tested each call against the candidates (§2.1). **Result: Moto runs all of them**, including the TOTP flow with real codes. The gap shim fills the two Moto lacks (`RevokeToken`, `ResendConfirmationCode`), and the token-verification fallback below is needed in its JWKS-only form (§2.2). Where an emulator falls short, the fallback rules are:
- **Token verification:** emulator tokens have a different issuer and JWKS URL. The API gains two optional settings, `COGNITO_ISSUER` and `COGNITO_JWKS_URI`, read in `lib/config.ts`. When absent (always, in AWS), behaviour is exactly today's: `aws-jwt-verify` derives both from the user pool. A test pins this. *T-031: with Moto only `COGNITO_JWKS_URI` is needed, and it has to be read through a custom JWKS fetcher because `aws-jwt-verify` refuses `http://` (§2.2).*
- **MFA:** if the emulator can't run the TOTP flow, the local admin user is seeded with `mfaEnabled` on its profile, so the authorizer's admin-needs-MFA rule passes, and the TOTP screens can't be exercised locally. The local README says so. *T-031: not needed; Moto runs the TOTP flow.*
- **No local-only code paths in handlers.** The API code is the same as in AWS. Only endpoints and the two settings above differ, all through environment variables.

## 4. Generated, not hand-written

`local-infra/generate.py` reads `infrastructure/api.yaml` (with `cfn-lint`'s CloudFormation-aware YAML loader, so `!Ref`/`!GetAtt` parse) and writes `local-infra/.generated/` (gitignored):
- **`template.yaml`:** a SAM template.
  - One `AWS::Serverless::Function` per `AWS::Lambda::Function`, with `CodeUri` pointing at `api/dist/<name>`, the same runtime, architecture, memory and timeout, and the same environment variables with stack references replaced by local values;
  - one `AWS::Serverless::HttpApi` with every route and its authorizer (`REQUEST`, simple responses, `Authorization` identity source), so public routes stay public and protected routes stay protected.
- **`tables.json`:** every DynamoDB table's keys and GSIs, for seeding.
- **`env.json`:** SAM's per-function environment overrides: emulator endpoints through the AWS SDK's standard `AWS_ENDPOINT_URL_<SERVICE>` variables (no code change), local table names, key ids, the client secret ARN, `SITE_ORIGIN=http://localhost:5173`, and dummy credentials.
- **`csp.json`:** the security headers from `infrastructure/hosting.yaml`, for the Vite dev server.

A Python test in `tests/python/` checks that every function, route, table, GSI and environment variable in `api.yaml` appears in the generated output. It runs in `tools/ci.sh` and doesn't need Docker. Adding a route or table to `api.yaml` therefore needs no local change, and a template feature the generator can't translate fails CI instead of silently missing locally.

## 5. Safety: it can never touch AWS

- Every script in `local-infra/` sources `local-infra/env.sh`. It sets dummy credentials (`AWS_ACCESS_KEY_ID=local`, `AWS_SECRET_ACCESS_KEY=local`), unsets `AWS_PROFILE` and `AWS_SESSION_TOKEN`, and sets an endpoint variable for every service used.
- A guard runs before any AWS SDK or CLI call. It refuses to run unless every endpoint variable points at `localhost` or a compose service name, and the region is the local one.
- Seeded users use the reserved `.test` domain (`admin@observatorygrid.test`, ...), so no real address can receive anything. Nothing is sent anyway: mail is captured.
- **CLAUDE.md rule 2** gets one sentence: running `local-infra/` against the local emulators is allowed, through its guard; it is not AWS.

## 6. Running it

```
local-infra/up.sh       start emulators (docker compose), seed if empty, build the API (watching for changes),
                        start `sam local start-api` on :3000 and Vite on :5173, then print the seeded users
local-infra/down.sh     stop everything (data kept)
local-infra/reset.sh    stop, delete local data, start fresh and reseed
local-infra/mail.sh     list captured emails (verification codes, decision emails)
local-infra/smoke.sh    end-to-end checks against the running stack (§7)
```

- **Containers:** `local-infra/compose.yaml` runs the emulators on a Docker network `og-local`. `sam local start-api --docker-network og-local` puts the Lambda containers on the same network, so functions reach the emulators by service name.
- **Persistence:** ~~emulator data is kept in a Docker volume between runs; `reset.sh` deletes it.~~ *T-031: not possible with Moto, which keeps state in memory only; every `up` starts from the seed (§2.2).*
- **Code changes:** the API bundle is rebuilt by esbuild in watch mode. SAM runs each invocation in a fresh container, so the next request uses the new code, at the cost of a cold start per request. Vite reloads the site.
- **Cookies:** the session cookie is `__Host-` and `Secure`. Chrome and Firefox accept it on `http://localhost`; Safari does not. The README says to use Chrome or Firefox, or `up.sh --https` with a locally trusted certificate.
- **SAM CLI** is installed in `local-infra/.venv` (pip, pinned; Apache-2.0), separate from `tools/.venv`. No global install, no sudo.

**Seeded data** (`local-infra/seed.py`, idempotent):
- tables from `tables.json`;
- the Cognito pool, client and secret;
- KMS keys;
- the SES contact list;
- an API Gateway API with routes (for the Routes tab);
- the authorization seeds, imported from `infrastructure/deploy.py`'s bootstrap constants, so local and AWS bootstrap the same data;
- every feature flag on for `everyone` (`--flags off` to start dark);
- synthetic Lambda metrics for the last 7 days;
- users, password `Local-dev-1!` for all:

| User | Roles | Notes |
| --- | --- | --- |
| `admin@observatorygrid.test` | `admin` | real TOTP MFA on (§2.2: Moto runs it); `up.sh` prints the secret |
| `reviewer@observatorygrid.test` | (role with `researchers:review`) | |
| `researcher@observatorygrid.test` | `researcher` | an approved application |
| `applicant@observatorygrid.test` | — | a pending application |
| `user@observatorygrid.test` | — | |

## 7. Smoke test

`local-infra/smoke.sh` (Python, standard library) drives the running stack over HTTP like the site does:
- sign in as each seeded user, and refresh;
- `GET /api/me` (permissions and features as seeded);
- profile read and update;
- admin endpoints allowed for admin and refused for others;
- submit an application as `user` and approve it as reviewer, then the next call as that user carries `researcher`;
- a captured decision email;
- usage counters incrementing;
- the Lambda metrics endpoint answering;
- a flag turned off making its route 404.

It is not part of `tools/ci.sh`, which must stay Docker-free and fast. It's run by T-035 and by anyone changing `local-infra/`.

## 8. Prerequisites

- **Docker** with access for your user. Today `docker` is installed, but the socket is refused: your user isn't in the `docker` group. Adding it needs sudo, so it is a human ticket (T-030). Ticket sessions inherit the group only if the scheduler is started after you log in again.
- Disk: about 3 GB of images (Lambda Node.js runtime, emulators).
- Network on first run, to pull images and install SAM CLI.

## 9. Tickets

| # | Title | Depends | Model |
| --- | --- | --- | --- |
| T-030 | Docker access for your user (human) | — | — |
| T-031 | Emulator compatibility spike: test every SDK command we use, and token verification, against the candidates; choose the stack | T-030 | opus |
| T-032 | Local infra foundation: SAM CLI venv, `compose.yaml`, the generator and its CI test, `env.sh` guard, `up`/`down`/`reset`, CLAUDE.md rule 2 sentence | T-031 | sonnet |
| T-033 | Seeding and token-verification settings (`COGNITO_ISSUER`/`COGNITO_JWKS_URI`), local users | T-032, T-029 | opus |
| T-034 | Site dev server (proxy, CSP from `hosting.yaml`), mailbox, synthetic metrics, smoke test, `local-infra/README.md` | T-033 | sonnet |
| T-035 | Run it locally and check (human) | T-034 | — |

## 10. Open questions

1. **DynamoDB Local's licence.** It's free to use but not open source (the "Amazon DynamoDB Local License Agreement"). It runs as a dev-time container and is never redistributed with our code, so CLAUDE.md rule 1 (about dependencies we ship) arguably doesn't apply. Moto (Apache-2.0) also emulates DynamoDB, and T-031 compares the two. Recommended: allow DynamoDB Local as a dev-only tool if it's clearly better, and record that in CLAUDE.md.
2. **LocalStack** would cover most services in one container, but its free tier now requires an account and auth token, and Cognito has never been in its free tier. Recommended: leave it out unless T-031 finds the open-source options can't do something we need.

**Answers (T-031, §2.1):**
1. **DynamoDB Local isn't needed.** All 17 DynamoDB checks (conditional writes, `ADD`, transactions and their cancellation, sparse and `INCLUDE` GSIs, paging) gave identical results on Moto and on DynamoDB Local 3.3.2. It would bring a licence that isn't open source, a CLAUDE.md exception and a second container for no gain. Use Moto; CLAUDE.md stays unchanged.
2. **LocalStack isn't needed.** The open-source set (Moto, local-kms, and the small shim) covers every command we use, so LocalStack wasn't tested. It still needs an account and an auth token, which goes against §1 ("no account").
