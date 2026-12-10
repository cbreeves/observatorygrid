---
id: T-115
title: Costs fetch and API: daily Cost Explorer snapshot, CostsTable, IAM exception, GET /api/costs
milestone: M15 Platform costs
status: done
depends: []
size: M
model: opus
human_input: none
---
# T-115: Costs fetch and API: daily Cost Explorer snapshot, CostsTable, IAM exception, GET /api/costs

## Goal
A daily snapshot of the AWS bill (by service, record type, daily this month, 12 months, users and visits) is stored without anything account-specific, and signed-in users read it from `GET /api/costs`.

## Background
Design: `docs/design/platform-costs.md` §2–§5. **IAM exception (repeated here as CLAUDE.md rule 3 requires):** `ce:GetCostAndUsage` and `ce:GetCostForecast` on `Resource: "*"`, only on `CostsFetchFunction`'s role, read-only, with a comment in the template citing `docs/design/platform-costs.md` §4. Model the template and test on the existing `cloudwatch:GetMetricData` exception (`UsageReadFunction`, `api/test/iam-template.test.ts`). Tests stub the Cost Explorer, Cognito and DynamoDB clients; nothing calls AWS.

## Scope
1. `CostsTable` (§3), `CostsFetchFunction` with an EventBridge Scheduler rule (daily 07:00 UTC), its role (the exception plus scoped `CostsTable` write, `UsageTable` query, `cognito-idp:DescribeUserPool` on the pool ARN); `deploy.py` and `infrastructure/README.md` updated (rule 6), including how to invoke the fetch by hand after deploying.
2. Fetch: the three Cost Explorer queries of §3 (Cost Explorer client pinned to `us-east-1`, pagination via `NextPageToken`), users and visits; map to the snapshot shape, **dropping everything account-specific** (no account ID, ARNs, usage types, resource IDs); write `LATEST` and the dated copy (TTL 400 days). Fail without overwriting `LATEST` on error, and log only counts and error names.
3. `GET /api/costs` (`auth: 'authenticated'`, flag `costs`, `removeWith: 'T-118'`), served by a function **without** Cost Explorer permissions; Other grouping (< 1 %); `fetchedAt`, `estimated`; 503-style "not yet available" before the first fetch.
4. Tests: IAM (only this role has `ce:*`; nothing else on `*` in it; the comment present); mapping drops account-specific fields (fixture includes an account ID and usage types that must not appear in the stored item or the response); record-type lines and net totals; Other grouping; per-user and per-1,000-visits math with zero users/visits; flag off → 404; signed-out → 401/403.

## Out of scope
- The page (T-116); forecasts; non-AWS costs.

## Acceptance criteria
- [x] Scope 1–4.
- [x] `python3 infrastructure/deploy.py lint` and `--dry-run` pass.
- [x] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test
python3 infrastructure/deploy.py lint
tools/ci.sh
```

## Follow-ups
- Add `costs` and `costs-fetch` to `UsageReadFunction`'s `FUNCTION_NAMES` (and the site's usage page labels, if it has a fixed list) so the daily fetch's errors and duration show on the usage page.
- T-118 (human): enable Cost Explorer in the Billing console, deploy `api`, run `authz-bootstrap` (seeds `GET /api/costs` → `authenticated`), then `deploy.py costs-fetch`, and turn the `costs` flag on for a role to check.

## Progress log

### 2026-12-10 (headless run)
The earlier interrupted run had left nothing in the worktree (clean tree, no commits past `main`'s merge of T-067), so the work started from the ticket.

Done:
- **Template (`infrastructure/api.yaml`)**: `CostsTable` (pk/sk, TTL `expiresAt`, PITR, deletion protection, retained; AWS-owned encryption with a Checkov skip and its reason, like `UsageTable`: no personal data). `CostsFetchFunction` + `CostsFetchRole`: logs, `CostsTable` `PutItem`/`GetItem` (GetItem reads the previous `LATEST` so past months keep the user counts recorded then), `UsageTable` `Query`, `cognito-idp:DescribeUserPool` on `!ImportValue observatorygrid-user-pool-arn`, and the approved exception `ce:GetCostAndUsage` + `ce:GetCostForecast` on `'*'` with its comment citing CLAUDE.md rule 3 and `docs/design/platform-costs.md` §4. `CostsFetchSchedule` (daily `cron(0 7 * * ? *)`) with its own `events.amazonaws.com` invoke permission. `CostsFunction` + `CostsRole` (logs, `CostsTable` `GetItem`, `UsageTable` `UpdateItem` for the middleware's API counters; no Cost Explorer), `CostsIntegration`, `CostsRoute` (`GET /api/costs`, JWE authorizer), outputs `CostsTableName`, `CostsFetchFunctionName`.
- **Fetch (`api/src/handlers/costs-fetch.ts`, `api/src/lib/costs.ts`)**: the three §3 queries (UnblendedCost; monthly by SERVICE filtered to Usage and by RECORD_TYPE for 12 months + this month; daily by SERVICE for this month), Cost Explorer client pinned to `us-east-1`, `NextPageToken` pagination; end dates are today (exclusive), and on the 1st there is no daily query. Users from `EstimatedNumberOfUsers`; visits per month summed from the `visit#*` counters of each day in UsageTable. The mapping copies only period starts, group names, amounts, the currency and `Estimated`; a group key that is not a plain name (account ID, ARN, IDs, digit runs, `:`) becomes `Unnamed`. Writes the dated copy (`expiresAt` = now + 400 days), then `LATEST`; any error → nothing written, one log line with the error name, and the invocation fails with `CostsFetchFailed` whose message holds only that name. Success logs counts only.
- **API (`api/src/handlers/costs.ts`)**: `GET /api/costs`, `auth: 'authenticated'`, flag `costs` (`removeWith: 'T-118'`, declared in `flags.ts`, site flag names regenerated); response: `fetchedAt`, `estimated`, `currency`, `lastMonth`, `thisMonth`, `daily` and `months` (each month: services with shares and services < 1 % grouped as Other, `usage`, `adjustments` = the other record types in the order Credit, Refund, Tax, Support, others, `net` = sum of all record types, `users`, `visits`, `perUser`, `perThousandVisits`, null when there is nothing to divide by). 503 `not_yet_available` before the first fetch.
- **deploy.py / README (rule 6)**: `GET /api/costs` → `authenticated` in `authz-bootstrap`; new step `costs-fetch` (invokes the function once via `aws lambda invoke`, prints the counts, fails if the fetch failed; `--dry-run` prints, `--review` refused) and README §8 describing it, the table row and the bootstrap list.
- **Tests**: `api/test/costs.test.ts` (19: queries, pagination, 1st-of-month, mapping drops account ID/ARN/account name/usage types from stored items, response and logs, record-type lines and net, Other grouping, per-user and per-1,000-visits with zero/unknown users and visits, user counts carried over, failure paths write nothing, flag off → 404 with no read, signed-out → the authorizer refuses with no or tampered token and the function alone returns 500 without reading); `api/test/iam-template.test.ts` (only `CostsFetchRole` has `ce:*`, exactly the two actions; nothing else of that role on `*`; the comment; the read role; the schedule); `tests/python/test_api_iam.py` `CostsRights`; `tests/python/test_deploy_bootstrap.py` (the route requirement, the `costs-fetch` step's invoke, failure, dry run and review).
- Dependency: `@aws-sdk/client-cost-explorer` ^3.1188.0 (Apache-2.0); `npm install` also moved a few shared `@aws-sdk` sub-packages by a patch version in the lockfile.

Verification: `npm --prefix api test` → 685 pass, 0 fail. `python3 infrastructure/deploy.py lint` → pass. `python3 infrastructure/deploy.py api costs-fetch --dry-run` → pass, run with a stub `aws` on PATH that refuses every call, so the read-only stack-output lookups did not reach AWS (placeholders were printed); nothing executed. `tools/ci.sh` → CI OK (all steps).

Deviations:
- The schedule is an EventBridge rule (`AWS::Events::Rule`, like `RequestsExpirySchedule`), not an `AWS::Scheduler::Schedule`: same daily trigger, no extra scheduler role, and `local-infra/generate.py` already knows the type.
- Existing tests that list every schedule invoke permission (`iam-template.test.ts`, `test_api_iam.py`) and every declared flag (`flags.test.ts`, `admin.test.ts`) were extended to name the new ones exactly; none was loosened.
- The fetch role also has `dynamodb:GetItem` on `CostsTable` (read the previous `LATEST`), beyond the design's "CostsTable write".

Blockers: none for this ticket. Deploying and the first fetch are T-118 (human); see Follow-ups.
