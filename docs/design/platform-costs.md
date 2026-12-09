# Platform costs page

Status: **approved plan** (2026-12-09), including the IAM exception in §4. Tickets T-115–T-118.

## 1. Goal

Any signed-in user can see what running ObservatoryGrid costs: the AWS bill by service for **last month** and **this month so far**, a daily chart for this month, the past 12 months, and what that comes to per registered user and per 1,000 visits.

## 2. Decisions (2026-12-09)

1. **Source: AWS Cost Explorer**, fetched **once a day** by a scheduled Lambda into a snapshot; page views read only the snapshot. About 4 Cost Explorer requests a day at $0.01 each (≈ $1.20/month).
2. **Whole account:** the AWS account is dedicated to ObservatoryGrid, so everything billed to it counts (including tax, support and the domain).
3. **Shown:** by-service tables for last month and this month to date; a **daily chart** for this month; a **12-month history**; **cost per registered user** and **per 1,000 visits**. No forecast.
4. **Usage first, then credits and tax:** service lines show usage cost (`RECORD_TYPE = Usage`); below them, separate lines for credits, refunds, tax and other record types; then the **net billed** amount.
5. **IAM exception** (§4), approved: Cost Explorer read actions accept only `Resource: "*"`.

## 3. Data

`CostsFetchFunction` (EventBridge Scheduler, daily 07:00 UTC; also invocable by hand) calls Cost Explorer (endpoint `us-east-1`; amounts in USD, `UnblendedCost`):

1. **Monthly, 12 months + this month, by `SERVICE`**, filtered to `RECORD_TYPE = Usage`.
2. **Monthly, same range, by `RECORD_TYPE`** (Usage, Credit, Refund, Tax, Support, others) for the credits/tax lines and net totals.
3. **Daily, this month, by `SERVICE`** (usage), for the chart.

Plus, for the per-user figures: the user pool's **`EstimatedNumberOfUsers`** (`cognito-idp:DescribeUserPool` on our pool only) and the month's **visits** from `UsageTable` (`usage-counting.md`; visits are the honest stand-in for users, since unique visitors aren't counted). These are recorded per month at fetch time.

**Snapshot** stored in a small `CostsTable` (`pk = SNAPSHOT`, `sk = LATEST` and `sk = <YYYY-MM-DD>` for one per day, 400 days TTL), no personal data, PITR. It contains service names, amounts, record types, user and visit counts, the fetch time and Cost Explorer's `Estimated` flag. **Never** the account ID, ARNs, resource IDs, usage types or anything account-specific beyond service names; the fetch maps the response to this shape and drops everything else (tested).

Services below 1 % of a month's usage total are grouped as **Other** in the page (the snapshot keeps them).

## 4. IAM exception (CLAUDE.md rule 3)

`ce:GetCostAndUsage` and `ce:GetCostForecast` have no resource-level permissions; AWS accepts only `Resource: "*"`. This is the second approved exception to rule 3. It is **read-only**, granted **only** to `CostsFetchFunction`'s role, carries a comment saying why next to it in the template, and an IAM template test asserts that no other role has `ce:*` and that this role has nothing else on `*`. (`ce:GetCostForecast` is included so a forecast can be added later without a new exception; the code doesn't call it now.) The role's other permissions are scoped: `CostsTable` write, `UsageTable` read (query by day), `cognito-idp:DescribeUserPool` on the user pool ARN.

`GET /api/costs` is served by a separate read path with **no** Cost Explorer permission: it only reads `CostsTable`.

## 5. API and page

- `GET /api/costs` (`auth: 'authenticated'`, flag `costs`): the latest snapshot, shaped for the page (Other grouping applied), with `fetchedAt` and `estimated`.
- **Page** `/costs`, left-nav **Platform costs** (`access: { feature: 'costs' }` for signed-in users), built from `site/src/ui` primitives:
  - header with "Data as of …" and a note that this month's figures are estimates until AWS finalizes the bill;
  - **Last month** and **This month to date** tables side by side: service (with a one-line plain description from a static map, e.g. "AWS Lambda: runs the API"), amount, share; then credits/refunds, tax, other, **net billed**;
  - **Daily chart** for this month: stacked bars of the top 5 services plus Other (uPlot), with a table alternative;
  - **12 months:** monthly net totals as a small chart and a table;
  - **Per user:** each month's net divided by registered users, and per 1,000 visits, with how each is computed.
- Keyboard and accessibility per `docs/design/help.md` §5.

## 6. Not in this plan

A forecast; costs outside AWS (registrar, email services, GitHub, AI tools); revenue (pay-per-use downloads, later); per-feature cost attribution (would need cost allocation tags); alerts on spend (AWS Budgets, set up by hand).

## 7. Tickets

| # | Title | Depends | Model |
| --- | --- | --- | --- |
| T-115 | Costs fetch and API: scheduled Cost Explorer snapshot, `CostsTable`, IAM exception, `GET /api/costs`, flag | — | opus |
| T-116 | Platform costs page: tables, daily chart, 12-month history, per-user figures | T-115, T-087 | sonnet |
| T-117 | Help: platform costs | T-116, T-087 | sonnet |
| T-118 | Enable Cost Explorer, deploy costs, and check (human) | T-116 | — |
