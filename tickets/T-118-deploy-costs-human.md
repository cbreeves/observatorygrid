---
id: T-118
title: Enable Cost Explorer, deploy platform costs, and check (human)
milestone: M15 Platform costs
status: todo
depends: [T-116]
size: S
human_input: required
---
# T-118: Enable Cost Explorer, deploy platform costs, and check (human)

## Goal
The costs page shows the real bill, matching the Billing console, with nothing account-specific exposed.

## Background
Design: `docs/design/platform-costs.md`. Cost Explorer must be enabled once in the Billing console (first data can take up to 24 hours).

## Scope
1. Billing console → Cost Explorer: enable it (if not already); wait for data.
2. `python3 infrastructure/deploy.py api --review` (check `CostsFetchFunction`'s role: the `ce:` exception with its comment, nothing else on `*`), then `api`, `authz-bootstrap --admin-email <you>`, `site`.
3. Invoke the fetch by hand (as `infrastructure/README.md` describes); confirm a `LATEST` item in `CostsTable`.
4. Flag `costs` off: no nav item, 404. Turn it on for your test account, then:
   - [ ] Last month's net matches the Billing console's bill for that month (within cents); services match.
   - [ ] Credits and tax appear as separate lines when present.
   - [ ] Daily chart and 12 months render; per-user figures look right.
   - [ ] The `/api/costs` response and the `CostsTable` item contain no account ID, ARNs or usage types.
5. Turn `costs` on for everyone; record results; `tools/tickets/tickets.py set T-118 done`.

## Out of scope
- Forecasts, non-AWS costs.

## Acceptance criteria
- [ ] All checks pass.

## Verify
```bash
# see Scope
```

## Follow-ups
-

## Progress log
