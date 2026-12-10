---
id: T-035
title: Run the app locally and check (human)
milestone: M5 Local infrastructure
status: todo
depends: [T-034]
size: S
human_input: required
---
# T-035: Run the app locally and check (human)

## Goal
You can work on the app locally, and it behaves like the deployed one apart from the documented gaps.

## Scope
1. `local-infra/up.sh`, then open http://localhost:5173 in Chrome or Firefox.
2. Check:
   - [ ] Sign in as each seeded user (`local-infra/README.md`); each sees what their roles allow, and nothing else.
   - [ ] As `user@observatorygrid.test`, apply to be a researcher. As reviewer, reject with "may edit and resubmit" and a message. `local-infra/mail.sh` shows the email. Edit, resubmit, approve. The left nav and `/researcher` update without a reload.
   - [ ] In Admin → Features, turn `researchers` off. The Research Application item disappears and `/researcher` is not found.
   - [ ] Admin → Usage shows page views from your browsing, and synthetic Lambda charts.
   - [ ] Change some API code: the next request runs it.
   - [ ] `local-infra/reset.sh` returns to the seeded state.
3. Record the results below, then `tools/tickets/tickets.py set T-035 done`.

## Acceptance criteria
- [ ] All checks above pass.

## Follow-ups
-

## Progress log
