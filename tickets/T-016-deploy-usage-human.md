---
id: T-016
title: Deploy usage counting and the Usage tab (human)
milestone: M2 Usage
status: todo
depends: [T-009, T-012, T-014, T-015, T-029]
size: S
human_input: required
---
# T-016: Deploy usage counting and the Usage tab (human)

## Goal
Usage counting and the Usage tab are live, together with the Privacy Policy addition, and they collect nothing identifying.

## Scope
0. Usage counting is behind the `usage-counting` flag (`docs/design/feature-flags.md` §8). If everything is already deployed by T-009, skip step 1; turn the flag on (`everyone`) in Admin → Features, then check.
1. Review, then deploy:
   ```bash
   python3 infrastructure/deploy.py api --review
   python3 infrastructure/deploy.py api
   python3 infrastructure/deploy.py authz-bootstrap --admin-email <your email>   # adds usage:read seeds
   python3 infrastructure/deploy.py hosting site
   ```
2. Check:
   - [ ] The Privacy page shows the usage paragraph and the new effective date.
   - [ ] Browsing as a signed-out visitor raises the day's counters in the Usage tab; browsing as yourself (admin) does not.
   - [ ] With Global Privacy Control on in the browser, no `/api/usage/view` request is sent (browser dev tools, Network tab).
   - [ ] In the AWS console, `UsageTable` items hold only counts, and the collector's log group has no IP addresses, User-Agents or request bodies.
   - [ ] The Lambda section shows invocations and average/median/max execution time for each function. 1 min is disabled for a 30-day window, with a reason.
   - [ ] A test account given only `usage:read` sees the Usage tab and no other admin tab.
3. Record the results below, then `tools/tickets/tickets.py set T-016 done`.

## Acceptance criteria
- [ ] All checks above pass.

## Follow-ups
-

## Progress log
