---
id: T-116
title: Platform costs page: tables, daily chart, 12-month history, per-user figures
milestone: M15 Platform costs
status: todo
depends: [T-115, T-087]
size: M
model: sonnet
human_input: none
---
# T-116: Platform costs page: tables, daily chart, 12-month history, per-user figures

## Goal
Signed-in users can read what the platform costs, clearly explained.

## Background
Design: `docs/design/platform-costs.md` §5. UI: `docs/design/ui.md`, uPlot (already used by the Usage tab), keyboard rules `docs/design/help.md` §5.

## Scope
1. `/costs` and the left-nav item **Platform costs** (flag `costs`, signed-in users).
2. Last month and this month tables (service with a plain description from a static map; amount; share; credits/refunds, tax, other, net billed), "data as of" and the estimate note.
3. Daily stacked bars (top 5 + Other) for this month and the 12-month net totals chart, each with a table alternative.
4. Per registered user and per 1,000 visits, with how they're computed.
5. Tests: rendering from fixture data, Other grouping shown, unknown services get a generic description, empty state before the first fetch, tab order and axe.

## Out of scope
- Help (T-117).

## Acceptance criteria
- [ ] Scope 1–5.
- [ ] `npm --prefix site run lint:css` passes.
- [ ] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix site test
tools/ci.sh
```

## Follow-ups
-

## Progress log
