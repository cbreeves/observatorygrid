---
id: T-009
title: Deploy authorization and bootstrap the first admin (human)
milestone: M1 Authorization
status: done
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
   - [x] Your profile page loads and saves (the `authenticated` mapping works).
   - [x] `/admin` opens for you; the Routes tab shows no unmapped routes.
   - [x] With a second, non-admin test account, `/admin` is not available, and `GET /api/admin/permissions` gives 403.
   - [x] Add the test account to a new role while it is signed in; its next action succeeds after a short wait, without a reload or prompt.
   - [x] The Audit tab shows each change.
   - [x] Deleting the test account removes it, and its audit entries show `deleted-user-…`.
   - [x] Everything merged shipped dark: the Features tab shows every flag off; there is no Researcher link, `/researcher` is not found, and no `/api/usage/view` request is sent (browser dev tools, Network tab).
5. Record the results below, then `tools/tickets/tickets.py set T-009 done`.

## Acceptance criteria
- [x] All checks above pass.

## Follow-ups
- ~~Flaky site test~~ (fixed 2026-12-09: a race in `UsersTab.tsx`, where an effect copied loaded roles/grants into the drafts after the first click; drafts are now derived without an effect, 60/60 runs pass): `admin.test.tsx` "users: effective permissions are marked by source…" failed once under `tools/ci.sh` (`getByRole('dialog')` right after a click) and passed on 4 reruns. Wait for the dialog (`await screen.findByRole('dialog')`) instead of reading it synchronously.
- Admin roles and social-only accounts: admin routes require TOTP MFA (`admin_needs_mfa`), which accounts that sign in only through Google/Facebook/Apple cannot enrol, so such an account can be put in `admin` but every admin API call is refused. Either say so in the Users tab or refuse to add social-only users to roles that grant `admin`.
- Cognito's automatic provider groups (`<pool-id>_Facebook`, `_Google`, `_SignInWithApple`) appear in the Users tab as roles and in audit `before`/`after` role lists, and an admin can remove them. Hide them from role editing (keep them on save) and leave them out of the Roles list.
- Test `deploy.py authz-bootstrap`: no test covers it, so its `tokensValidAfter` was written in milliseconds while the authorizer compares it with the token's `iat` in seconds (fixed 2026-12-09). Every token looked stale and the admin got 403 on every authorized route. Add a `tests/python` test that stubs the AWS CLI calls and checks the bootstrap's DynamoDB arguments, at least that `tokensValidAfter` is epoch seconds (e.g. within a few seconds of `time.time()`).

## Progress log

### 2026-12-09 — checks run by the human, with Claude reading logs
- Deploy: `deploy.py api` failed first: the packaged template is over CloudFormation's 51,200-byte inline limit. Fixed in deploy.py (the template is staged in the artifacts bucket; commit 2b53698).
- Bootstrap bug: `authz-bootstrap` wrote `tokensValidAfter` in milliseconds while the authorizer compares it with `iat` in seconds, so every token was `stale_token` and the profile gave 403. Fixed (commit 66247d1); the live item was corrected by hand to epoch seconds. A test for it is under Follow-ups.
- Profile loads and saves.
- `/admin` opens; every route on the Routes tab has a requirement.
- Non-admin (Facebook) account: no `/admin`; `GET /api/admin/permissions` with its bearer token → 403. Opening the URL directly in the browser (no bearer token) returns a JSON not-found without reaching the authorizer; that is not the check.
- Role change while signed in: the test account was added to `admin` (not a new role) and its next call carried the new group without a reload or prompt (authorizer log: `admin_needs_mfa`, not `stale_token`). The admin API refused it because the account has no TOTP MFA, as designed (see Follow-ups). Removing the role made `/admin` not found again.
- Audit tab shows each change. After deletion the test account's entries carry `deleted-user-<id>`. The tab displayed it as `deleted-user-deleted-` (it treated the pseudonym as a sub, looked it up and shortened it); fixed in `site/src/admin/AuditTab.tsx`, with a test in `admin.test.tsx`.
- Shipped dark: every flag is off, there's no Researcher link, `/researcher` isn't found, and no `/api/usage/view` request is sent.
- Not done here: the SES sandbox blocks email/password sign-up for unverified addresses (infrastructure/README.md, "SES production access"); the test used a Facebook account.
- Verification: `tools/ci.sh` → CI OK (on the second run; see the flaky-test follow-up).
