---
id: T-013
title: Usage read API: counters and Lambda execution metrics
milestone: M2 Usage
status: todo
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
- [ ] Both endpoints as above, with the tests in Scope 5.
- [ ] IAM exactly as in Scope 1; the `*` resource only for `GetMetricData`, with its comment.
- [ ] Bootstrap seeds and their tests updated.
- [ ] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test
tools/.venv/bin/python -I -m unittest discover -s tests/python -t tests/python -p 'test_deploy_bootstrap.py'
tools/ci.sh
```

## Follow-ups
-

## Progress log
