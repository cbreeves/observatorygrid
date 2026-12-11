---
id: T-126
title: Close the execute-api bypass of CloudFront (per-IP limits and forged X-Forwarded-For)
milestone: M17 Follow-ups and hardening
status: done
depends: []
size: M
model: opus
human_input: none
---
# T-126: Close the execute-api bypass of CloudFront (per-IP limits and forged X-Forwarded-For)

## Goal
Requests that skip CloudFront and call the default `execute-api` endpoint directly can't forge the client address used by the per-IP limits.

## Background
Source: T-109 #1. The per-IP limit (contact form and others) reads the address CloudFront appends to `X-Forwarded-For`. A client calling `https://<api-id>.execute-api…` directly can forge that header. Options named there: a secret origin header added by CloudFront and checked by the API, or a custom domain with the default endpoint disabled. Security (rule 3). Read the full text of each source follow-up in that ticket's `## Follow-ups` section before starting.

## Scope
1. Write the decision into a design doc (`docs/design/contact-inbox.md` or `authorization.md`): compare the two options on cost, rotation, deployment and failure modes, and pick one. Prefer the option that needs no new paid resource; if the choice needs the human (cost, a custom domain), set `blocked` with the comparison.
2. Implement it in the templates and the API (e.g. the authorizer or middleware rejects requests without the valid origin header), with the secret never in the repository or logs (rule 3).
3. Tests for the failure paths: missing header, wrong header, header from a rotated-out secret.
4. `deploy.py` and `infrastructure/README.md` describe the new steps (rule 6), including any secret creation and rotation the human runs.

## Out of scope
- Anything not listed above: put it under Follow-ups.

## Acceptance criteria
- [x] A direct `execute-api` call is refused.
- [x] Design decision recorded; deploy docs updated.
- [x] Failure-path tests; `tools/ci.sh` passes.

## Verify
```bash
python3 infrastructure/deploy.py lint
npm --prefix api test
tools/ci.sh
```

## Follow-ups
- **Deploy (human, `human_input: required`).** Nothing is live until the human runs `python3 infrastructure/deploy.py origin-secret hosting api` (first rollout: hosting starts sending the header, then the API requires it), then checks that `curl -s -o /dev/null -w '%{http_code}\n' https://<api-id>.execute-api.us-east-2.amazonaws.com/api/auth/providers` prints `403` and `https://observatorygrid.space/api/auth/providers` answers `200` (README, step 5, "Origin secret"). Needs a deployment ticket.
- **Authorizer runs before the origin check on protected routes.** A direct call with a well-formed (but bogus) JWE still invokes the authorizer (one KMS decrypt) before the function refuses it. The same is possible through CloudFront, and stage throttling bounds it, so it was left out (design §13.2). If it ever matters, the authorizer could check the origin header first.
- **Scheduled rotation.** Rotation is manual (`deploy.py origin-rotate`). A periodic reminder (or rotating at each release) could be considered.

## Progress log

### 2026-12-10
- The earlier interrupted run had left no changes; the work was done from scratch on this branch.
- **Decision** (`docs/design/authorization.md` §13): a secret origin header (option A), not a custom domain. A custom domain alone does not close the bypass (it must resolve publicly for CloudFront to reach it, so a client can call it directly and forge `X-Forwarded-For` just the same), and A needs no new paid resource. Compared on cost, rotation, deployment and failure modes in §13.1.
- **API:** `api/src/lib/origin.ts` (header `x-og-origin-verify`, current + previous secret, SHA-256 + constant-time comparison, fail closed in Lambda when the secret is missing, empty or under 32 characters). `api/src/lib/middleware.ts` checks it first, so every route behind `api()` answers 403 `forbidden` to a direct call, before routing. It logs only the route and the reason, never the value.
- **Templates:** `api.yaml` adds the parameters `OriginVerifyVersion` (required) and `OriginVerifyPreviousVersion` and the condition `HasPreviousOriginVerify`, and sets `ORIGIN_VERIFY`/`ORIGIN_VERIFY_PREVIOUS` on the 11 functions behind the HTTP API from `{{resolve:ssm:/observatorygrid/origin-verify:<version>}}`. `hosting.yaml` adds `OriginVerifyVersion` and `OriginCustomHeaders` on the API origin. No IAM change. The secret is never in the repository: it is a free standard-tier SSM `String` parameter that only `deploy.py origin-secret` writes, from a 0600 temporary file, never on a command line or in output.
- **deploy.py / README (rule 6):** new step `origin-secret` and group `origin-rotate` (`origin-secret api hosting api`). `api` always passes the latest version, plus the previous one while CloudFront still sends it. `hosting` passes the latest version. Guards: hosting refuses a version the API doesn't accept; api refuses while CloudFront routes `/api/*` without a header. The README's step 5 gains an "Origin secret" section (first rollout `origin-secret hosting api`, rotation, a curl check); step 6, the hosting table row, the Deploy section, the `app` section and the design notes are updated, plus a new `API_REVIEW_CHECKS` entry. `Deployer.query` now returns None if the AWS CLI can't be started (it raised before).
- **local-infra:** `generate.py` gives the functions a fixed non-secret local value and writes `.generated/proxy.json`, and `site/vite.local.config.ts`'s proxy (standing in for CloudFront) adds the header.
- **Tests:** `api/test/origin.test.ts` (12 tests: missing header with a forged X-Forwarded-For, empty, wrong, prefix/extension, rotated-out secret, previous accepted during rotation, unknown route refused the same way, fail closed when unconfigured, no value logged); `tests/python/test_deploy_origin.py` (version logic, rotation order, first rollout, the secret never on the command line or in output, dry run writes nothing; every AWS lookup stubbed); `tests/python/test_origin_template.py` (every function behind the API gets both variables; the CloudFront header comes from SSM); `test_local_generate.py` (local values and proxy.json).
- **Existing tests adjusted, not weakened:** `api/test/usage-read.test.ts` sets `AWS_LAMBDA_FUNCTION_NAME` (the handler reads its own name), which now turns the origin check on, so the test sets `ORIGIN_VERIFY` and sends the header like CloudFront does. `tests/python/test_deploy_analysis.py` and `test_deploy_api_review.py` stub the api step's new read-only lookups (SSM version, stack parameters), so they never reach the AWS CLI.
- **Verify:** `python3 infrastructure/deploy.py lint`: OK. `npm --prefix api test`: 883/883 pass. `tools/ci.sh`: CI OK (python tests 239, analysis tests 260, iac-security 344 passed / 0 failed, licenses OK).
- **Human, to make it live:** `python3 infrastructure/deploy.py origin-secret hosting api`, then the curl check above (Follow-ups). Until then nothing changes in AWS.
