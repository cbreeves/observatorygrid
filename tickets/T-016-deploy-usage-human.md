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
   - [x] The Privacy page shows the usage paragraph and the new effective date.
   - [x] Browsing as a signed-out visitor raises the day's counters in the Usage tab; browsing as yourself (admin) does not.
   - [x] With Global Privacy Control on in the browser, no `/api/usage/view` request is sent (browser dev tools, Network tab).
   - [x] In the AWS console, `UsageTable` items hold only counts, and the collector's log group has no IP addresses, User-Agents or request bodies.
   - [x] The Lambda section shows invocations and average/median/max execution time for each function. 1 min is disabled for a 30-day window, with a reason.
   - [x] A test account given only `usage:read` sees the Usage tab and no other admin tab.
3. Record the results below, then `tools/tickets/tickets.py set T-016 done`.

## Acceptance criteria
- [x] All checks above pass.

## Follow-ups
-

## Progress log
### 2026-12-09 — checks run by the human, with Claude reading logs
- Step 1 skipped: everything was deployed under T-009. Before step 0 every flag was off (no `FLAG#` items; `/api/features` returned `[]`), so there were no beacons and no page counts, as designed. Then `usage-counting` was set to `everyone` in Admin → Features.
- The Privacy page shows the usage paragraph and the new effective date.
- Signed-out browsing raises the day's counters; the human's own (admin) browsing does not. With Global Privacy Control on, no `/api/usage/view` request is sent. Signed-out visitors reach only the registration pages and the blog.
- Data: access log shows 5 `POST /api/usage/view` → 204 in 2 h. The collector's application log lines carry only route, status and duration; none match IP, User-Agent or body patterns. `UsageTable` (36 items) has only `pk` (`DAY#<date>`), `sk` (kind#page-or-route#status class) and `n`.
- The Lambda section shows invocations and avg/median/max per function and looks reasonable.
- A test account with only `usage:read` sees the Usage tab and no other admin tab.
