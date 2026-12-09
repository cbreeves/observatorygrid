---
id: T-115
title: Costs fetch and API: daily Cost Explorer snapshot, CostsTable, IAM exception, GET /api/costs
milestone: M15 Platform costs
status: todo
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
- [ ] Scope 1–4.
- [ ] `python3 infrastructure/deploy.py lint` and `--dry-run` pass.
- [ ] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test
python3 infrastructure/deploy.py lint
tools/ci.sh
```

## Follow-ups
-

## Progress log
