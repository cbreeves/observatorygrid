---
id: T-009
title: Deploy authorization and bootstrap the first admin (human)
milestone: M1 Authorization
status: todo
depends: [T-003, T-004, T-008, T-010, T-028, T-029]
size: S
human_input: required
---
# T-009: Deploy authorization and bootstrap the first admin (human)

## Goal
Authorization is live, you are the first admin, and nothing that worked before is broken.

## Background
Design: `docs/design/authorization.md` §6. T-003 denies unmapped routes, so the `api` deploy and `authz-bootstrap` must run in one sitting, in this order.

## Scope
1. Turn on TOTP MFA on your own account first (Profile page); bootstrap refuses without it.
2. Review first: `python3 infrastructure/deploy.py api --review`, and look at the change set.
3. In one sitting:
   ```bash
   python3 infrastructure/deploy.py api
   python3 infrastructure/deploy.py authz-bootstrap --admin-email <your email>
   python3 infrastructure/deploy.py hosting site
   ```
4. Check:
   - [ ] Your profile page loads and saves (the `authenticated` mapping works).
   - [ ] `/admin` opens for you; the Routes tab shows no unmapped routes.
   - [ ] With a second, non-admin test account, `/admin` is not available, and `GET /api/admin/permissions` gives 403.
   - [ ] Add the test account to a new role while it is signed in; its next action succeeds after a short wait, without a reload or prompt.
   - [ ] The Audit tab shows each change.
   - [ ] Deleting the test account removes it, and its audit entries show `deleted-user-…`.
   - [ ] Everything merged shipped dark: the Features tab shows every flag off; there is no Researcher link, `/researcher` is not found, and no `/api/usage/view` request is sent (browser dev tools, Network tab).
5. Record the results below, then `tools/tickets/tickets.py set T-009 done`.

## Acceptance criteria
- [ ] All checks above pass.

## Follow-ups
- Test `deploy.py authz-bootstrap`: no test covers it, so its `tokensValidAfter` was written in milliseconds while the authorizer compares it with the token's `iat` in seconds (fixed 2026-12-09). Every token looked stale and the admin got 403 on every authorized route. Add a `tests/python` test that stubs the AWS CLI calls and checks the bootstrap's DynamoDB arguments, at least that `tokensValidAfter` is epoch seconds (e.g. within a few seconds of `time.time()`).

## Progress log
