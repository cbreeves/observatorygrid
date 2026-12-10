---
id: T-013
title: Usage read API: counters and Lambda execution metrics
milestone: M2 Usage
status: done
depends: [T-003, T-004, T-011]
size: M
model: opus
human_input: none
---
# T-013: Usage read API: counters and Lambda execution metrics

## Goal
Users with `usage:read` can fetch usage counters and Lambda execution metrics (invocations; average, median and maximum duration; errors) for a chosen time window and bucket size.

## Background
Design: `docs/design/usage-counting.md` §4 (Viewing it) and §4.1 (the Usage tab: windows, buckets, CloudWatch limits, routes, IAM exception). CLAUDE.md rule 3 names the one IAM exception this ticket uses; use no other.

## Scope
1. `infrastructure/api.yaml`:
   - `UsageReadFunction` (`api/dist/usage-read`, added to `api/build.mjs`), log group, integration, invoke permission;
   - routes `GET /api/usage/counters` and `GET /api/usage/lambda`, with `JweAuthorizer`;
   - env: `USAGE_TABLE`, and `FUNCTION_NAMES`: a JSON object from label to function name (`!Ref`) for auth, authorizer, profile, admin and usage-collect. Its own name comes from `AWS_LAMBDA_FUNCTION_NAME` at run time; no self-reference;
   - role: `dynamodb:Query` and `dynamodb:UpdateItem` (the middleware's own counters) on `UsageTable`, and `cloudwatch:GetMetricData` on `Resource: "*"`, with a comment citing the design (§4.1). No other permissions.
2. `api/src/handlers/usage-read.ts` on the middleware, with `require: 'usage:read'` on both routes:
   - **`/counters?from=&to=&bucket=day|week|month`:** one `Query` per UTC day (in parallel, at most 366 days), summed into buckets (ISO weeks starting Monday; calendar months). Returns series for views, visits and signed-in views, and totals for top pages, top referrers, API calls by route and status class, and events;
   - **`/lambda?from=&to=&period=&functions=`:** `GetMetricData` on `AWS/Lambda` with dimension `FunctionName`, for known names only: `Invocations` Sum, `Duration` Average / p50 / Maximum, `Errors` Sum. Empty buckets: counts are 0, durations `null`. Follow `NextToken` until done.
3. `api/src/lib/metric-window.ts` (pure, shared with the site by copying the rules into T-015's tests): validates a window and period against §4.1:
   - periods 60, 300, 900, 1800, 3600, 21600, 86400;
   - minimum period by the window start's age: ≥ 15 days → 300; ≥ 63 days → 3600; > 455 days → refused;
   - at most 1,440 points;
   - `from` < `to`, and `to` not in the future (beyond one period).
   It returns each refusal with a human-readable reason, and the smallest period that would work.
4. `infrastructure/deploy.py` `authz-bootstrap` (T-004) also seeds `PERM#usage:read`, grants it to the `admin` role, and maps both read routes to `usage:read`. Update its tests and README.
5. Tests:
   - every rule in `metric-window.ts`;
   - counter bucketing (week and month boundaries, UTC);
   - the `GetMetricData` request shape (namespace, stats, period, only known function names; unknown names refused);
   - gap handling;
   - pagination;
   - `usage:read` enforced in code.

## Out of scope
The UI (T-015).

## Acceptance criteria
- [x] Both endpoints as above, with the tests in Scope 5.
- [x] IAM exactly as in Scope 1; the `*` resource only for `GetMetricData`, with its comment.
- [x] Bootstrap seeds and their tests updated.
- [x] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test
tools/.venv/bin/python -I -m unittest discover -s tests/python -t tests/python -p 'test_deploy_bootstrap.py'
tools/ci.sh
```

## Follow-ups
- When `AdminFunction` lands (T-005), add `"admin":"${AdminFunction}"` to `UsageReadFunction`'s `FUNCTION_NAMES` in `infrastructure/api.yaml`, so the Lambda metrics view covers it (design §4.1 lists it).
- T-016 (human): after the `api` deploy, run `deploy.py authz-bootstrap` again so `PERM#usage:read`, the `admin → usage:read` grant and the two read routes are seeded. Until then the authorizer denies both read routes.
- T-015: `metric-window.ts` counts points over the window *aligned* to the period (`from` rounded down, `to` rounded up). The site's copy of the rules must do the same.

## Progress log

### 2026-12-09
The earlier run left no changes on this branch, so this run started from the ticket. T-003, T-004 and T-011 are all `done`.

**Done**
- `api/src/lib/metric-window.ts`: pure `checkWindow({from, to, period, now})`. It returns every refusal (`period`, `order`, `future`, `retention`, `too_old`, `points`), each with a human-readable reason, plus `smallestPeriod`, the smallest allowed period that makes the window valid, or `null` if none does. Also exports `alignWindow` and `minPeriodForStart`.
- `api/src/handlers/usage-read.ts`, built on the middleware. Both routes have `auth: 'authenticated'` and `require: 'usage:read'`, and `api(routes, { require: 'usage:read' })` adds the same requirement to the whole handler.
  - `GET /api/usage/counters?from=YYYY-MM-DD&to=YYYY-MM-DD&bucket=day|week|month`: `from` and `to` are inclusive UTC dates, at most 366 days. It runs one `Query` per day (each following `LastEvaluatedKey`) in parallel, with at most 32 in flight. Results are summed into buckets: UTC days, ISO weeks from Monday, or calendar months, with empty buckets as zeros. It returns `series` (views, visits, signedInViews), `totals`, `topPages` (top 100), `topReferrers` (top 100), `api` (by route: total, 2xx, 3xx, 4xx, 5xx) and `events`.
  - `GET /api/usage/lambda?from=&to=&period=&functions=`: `from` and `to` are ISO times, checked with `checkWindow`. A refusal returns 400 `invalid_window` with the reasons, `refusals` and `smallestPeriod`. `functions` is a comma-separated list of labels from `FUNCTION_NAMES` plus `usage-read` (its own name, from `AWS_LAMBDA_FUNCTION_NAME`). Empty means all of them; any other value, including a raw function name, returns 400 `invalid_functions`. One `GetMetricData` call is made on `AWS/Lambda` with dimension `FunctionName`, asking for Invocations Sum, Duration Average, p50 and Maximum, and Errors Sum, over the window aligned to the period, and it follows `NextToken` until done. The response has `timestamps` plus, for each function, arrays of `invocations`, `errors`, `durationAvg`, `durationP50` and `durationMax`. Empty buckets are 0 for counts and `null` for durations.
- `api/src/lib/config.ts`: `usageTable`. `api/build.mjs`: bundles `usage-read`.
- `infrastructure/api.yaml`: adds `UsageReadLogGroup`, `UsageReadRole`, `UsageReadFunction`, `UsageReadIntegration`, `UsageCountersRoute` and `UsageLambdaRoute` (both with `JweAuthorizer`), and `UsageReadInvokePermission`.
  - The role grants: Logs on its own log group; `dynamodb:Query` and `dynamodb:UpdateItem` on `UsageTable`; and `cloudwatch:GetMetricData` on `Resource: '*'`. That last grant carries a comment citing CLAUDE.md rule 3 and design §4.1. There are no other permissions. `UsageTable` uses AWS-owned encryption, so no KMS permission is needed.
  - Env: `USAGE_TABLE`, and `FUNCTION_NAMES` built with `!Sub` from the function resources (no self-reference). I checked that the folded scalar is valid JSON.
- `infrastructure/deploy.py` `authz-bootstrap`: also puts `PERM#usage:read`, the role grant `ROLE#admin / PERM#usage:read`, and `ROUTE#GET /api/usage/counters` and `ROUTE#GET /api/usage/lambda` → `usage:read` (constant `BOOTSTRAP_USAGE_READ_ROUTES`). All of these are conditional puts, as before. `infrastructure/README.md` step 7 is updated to match (rule 6) and says to run the step again after an `api` deploy that adds seeded routes.
- Tests:
  - `api/test/metric-window.test.ts` (11 tests): every rule and its boundaries (15, 63 and 455 days; 1,440 points; one period in the future), plus alignment and `smallestPeriod`.
  - `api/test/usage-read.test.ts` (15 tests): `usage:read` enforced in code (403, nothing read); bucket starts across week, month, year and leap-day boundaries; one Query per UTC day; totals; parameter refusals; the `GetMetricData` request shape (namespace, metrics, stats, period, dimensions, valid unique Ids); only known function names; gap handling; `NextToken` pagination; window alignment.
  - `api/test/routes.test.ts`: now includes the usage-read route table.
  - `tests/python/test_deploy_bootstrap.py`: items are keyed by (pk, sk) and the new seeds are asserted; a new test checks that the bootstrap's usage routes exist in `api.yaml`.

**New dependency:** `@aws-sdk/client-cloudwatch` ^3.1187.0 (Apache-2.0). It pulls in two transitive packages: `@smithy/middleware-compression` (Apache-2.0) and `fflate` (MIT). All three are on the allowed list.

**Deviations**
- `FUNCTION_NAMES` has no `admin` entry: this branch has no `AdminFunction` (T-005 is not merged), and a `!Ref` to a missing resource would break the template. See Follow-ups.
- The ticket left four details open, and I chose:
  - counters dates are inclusive;
  - the top lists are capped at 100;
  - the Lambda `functions` parameter takes labels;
  - the Lambda window is widened to whole periods before the points check, so the API gets back the buckets it asked for.

**Verification**
- `npm --prefix api test`: 100 tests, 100 pass.
- `tools/.venv/bin/python -I -m unittest discover -s tests/python -t tests/python -p 'test_deploy_bootstrap.py'`: 10 tests, OK.
- `tools/ci.sh`: CI OK (prerequisites, API typecheck, tests and bundle including `dist/usage-read`, site build, cfn-lint, 25 Python tests).

Nothing touched AWS. To make the routes live, the human deploys the `api` step and re-runs `authz-bootstrap` (T-016).
