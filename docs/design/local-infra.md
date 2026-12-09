# Local infrastructure

Status: **draft** (2026-12-09). Tickets T-030–T-035. Everything lives in `local-infra/`. `infrastructure/` is only read: its templates are the source the local setup is generated from, so the two can't drift.

## 1. Goal

Run the whole app on one machine: the site, the API with its authorizer, sign-in, the admin UI, researcher applications, usage counting and feature flags. Use seeded users and data, with no AWS account, no credentials, and nothing sent outside the machine. One command starts it, one stops it, and one resets it to a clean seeded state.

## 2. What can be simulated, and what can't

The API calls 7 AWS services through 39 distinct SDK commands, plus `aws-jwt-verify` for Cognito tokens. Each needs a local stand-in.

| AWS piece | Local stand-in | Fidelity |
| --- | --- | --- |
| Lambda functions | SAM CLI `sam local start-api`: each invocation runs in the official Lambda Node.js 24 container | high: same runtime and bundle (`api/dist/*`) |
| HTTP API, routes, Lambda authorizer (REQUEST, simple responses) | SAM CLI's local API Gateway, from a SAM template generated from `api.yaml` (§4) | high for routing and the authorizer. **No** throttling (`RouteSettings`), no authorizer caching, no access logs |
| DynamoDB (tables, GSIs, transactions) | an emulator (T-031 chooses: DynamoDB Local or Moto) | high. **TTL never deletes**; our code enforces expiry itself, so behaviour is the same |
| Cognito user pool (sign-up, admin sign-in, refresh, groups, users, TOTP MFA) | an emulator (T-031: Moto, or cognito-local) | **partial**: the most uncertain piece, see §3 |
| KMS (RSA-OAEP JWE key, symmetric data key, encryption context) | an emulator (T-031: Moto, or local-kms) | to verify: RSA `Decrypt` with `RSAES_OAEP_SHA_256` and `GetPublicKey` are essential |
| Secrets Manager (client secret) | emulator | high |
| SES v2 (decision emails, contact list) | emulator; **mail is captured, never sent**, and a local mailbox command shows it | high for what we use |
| CloudWatch `GetMetricData` (Usage tab, Lambda metrics) | emulator, with **synthetic Lambda metrics** seeded so the charts have data | the API path is real; the numbers are made up |
| API Gateway `GetRoutes` (admin Routes tab) | emulator, with an API and routes created from `api.yaml` | high |
| CloudFront + S3 site hosting, the viewer-request function | the Vite dev server: SPA routing, `/api/*` proxied to SAM, and the **same security headers (CSP)** read from `hosting.yaml` | medium: no edge, no caching, but the same CSP, so violations show up locally |
| **IAM** | **not evaluated.** Emulators accept any credentials | **none.** A missing or too-broad IAM permission only shows up in AWS. The least-privilege rules still rely on review and on cfn-lint |
| **Social sign-in** (Google, Facebook, Apple), hosted UI | **not simulated.** Locally the providers list is empty | none |
| Route 53, ACM, CloudFront edge | not needed locally | — |

So the honest answer: **the whole app runs locally**, with three things that can only be trusted in AWS: IAM, social sign-in, and anything edge-related (throttles, caching, headers set by CloudFront rather than the app).

## 3. Cognito is the risk

No emulator from AWS exists for Cognito. Our auth function depends on specific calls:
- `AdminInitiateAuth` with `ADMIN_USER_PASSWORD_AUTH` and `SECRET_HASH`, and `REFRESH_TOKEN_AUTH`;
- the TOTP MFA challenge (`AdminRespondToAuthChallenge`, `AssociateSoftwareToken`, `VerifySoftwareToken`);
- `RevokeToken`, `AdminUserGlobalSignOut`;
- access tokens carrying `cognito:groups`, signed with keys served from a JWKS URL.

T-031 tests each call against the candidates and records the results. Where an emulator falls short, the fallback rules are:
- **Token verification:** emulator tokens have a different issuer and JWKS URL. The API gains two optional settings, `COGNITO_ISSUER` and `COGNITO_JWKS_URI`, read in `lib/config.ts`. When absent (always, in AWS), behaviour is exactly today's: `aws-jwt-verify` derives both from the user pool. A test pins this.
- **MFA:** if the emulator can't run the TOTP flow, the local admin user is seeded with `mfaEnabled` on its profile, so the authorizer's admin-needs-MFA rule passes, and the TOTP screens can't be exercised locally. The local README says so.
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
- **Persistence:** emulator data is kept in a Docker volume between runs; `reset.sh` deletes it.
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
| `admin@observatorygrid.test` | `admin` | MFA marked on (§3) |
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
