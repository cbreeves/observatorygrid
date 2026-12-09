---
id: T-068
title: Deploy science requests and check (human)
milestone: M9 Science requests
status: todo
depends: [T-065, T-066, T-067, T-060, T-061]
size: S
human_input: required
---
# T-068: Deploy science requests and check (human)

## Goal
Science requests are live: a researcher publishes, observers find and commit, and the privacy rules hold.

## Background
Design: `docs/design/science-requests.md`. Ships dark behind `requests` until step 3. Needs a researcher test account (approved) and an observer test account with equipment (T-061).

## Scope
1. Deploy: `python3 infrastructure/deploy.py api --review` (look at `RequestsTable`, `RequestsFunction`, its IAM and KMS condition, the schedule), then `api`, `authz-bootstrap --admin-email <you>`, `site`.
2. Flag off: no Find requests / My requests items; the routes 404.
3. Turn `requests` on for everyone, then:
   - [ ] As the researcher: create a request from the **Occultation** template with a path near the observer's site and timing `gps-pps` hard; publish.
   - [ ] As the observer (camera timing not entered): it shows under **Matches if…** with "timing isn't recorded"; the fix link opens the camera; set timing; it moves to **Matches**.
   - [ ] The researcher popup appears only once matched.
   - [ ] Commit: the dialog shows name, key numbers and rounded location; the researcher's commitments view shows the same, and nothing more.
   - [ ] A second request the observer can't do (e.g. spectroscopy R ≥ 1000) shows under **Not possible** with the reason, and no researcher popup.
   - [ ] Edit the published request's time: the commitment shows **needs re-check**.
   - [ ] Admin → Requests: unpublish with a reason; the researcher sees it.
   - [ ] In the console, `RequestsTable`'s commitment has only the rounded location.
   - [ ] Delete the observer test account: its commitment is gone from the researcher's view.
4. Record the results below, then `tools/tickets/tickets.py set T-068 done`.

## Out of scope
- Notifications (later design).

## Acceptance criteria
- [ ] All checks pass.

## Verify
```bash
# see Scope
```

## Follow-ups
-

## Progress log
