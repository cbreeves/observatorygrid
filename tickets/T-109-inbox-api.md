---
id: T-109
title: Inbox API: table, submit, rate limits, admin routes, replies, issue link, notifications, retention, eraser, flag
milestone: M14 Contact and Inbox
status: done
depends: []
size: L
model: opus
human_input: none
---
# T-109: Inbox API: table, submit, rate limits, admin routes, replies, issue link, notifications, retention, eraser, flag

## Goal
Messages can be sent signed in or out, are rate-limited and stored privately, and admins can list, read, triage, note, reply to and link them to GitHub issues, with every change audited.

## Background
Design: `docs/design/contact-inbox.md` §2–§5. Public routes exist (`PublicRoute` in `api/src/lib/middleware.ts`; see `GET /api/features`, `POST /api/usage/view`). Templates and deploy docs change together (rule 6). Tests stub DynamoDB and SES; failure paths for the public route and permissions are tested (rule 3). Never log message text, emails, IPs or their hashes.

## Scope
1. `shared/contact.ts`: topics, limits, validation (used by API and site).
2. `InboxTable` (§5) and `InboxFunction` in `infrastructure/api.yaml` with least-privilege IAM, parameters `InboxNotifyAddress` and `InboxReplyTo`; `deploy.py` and `infrastructure/README.md` updated.
3. `POST /api/contact` (public) and `POST /api/contact/me` (authenticated), honeypot, rate limits (§4: user and HMAC-of-IP with a daily random salt stored in the table; TTLs), acknowledgement email, operations notification (debounced).
4. Admin routes (§4) behind `inbox:manage` (bootstrap grants it to `admin`), audited in the same transaction; `new` → `open` on first admin view; replies via SES with `Reply-To`; issue URL validation against the configured repository.
5. Retention TTLs on close/spam; eraser `inbox` in `eraseUser` (by `senderSub`).
6. Flag `contact` (`removeWith: 'T-114'`).
7. Tests: flag off → 404; honeypot stores nothing; rate limits (user and IP) including concurrency; validation; non-admin → 403 on every admin route; audit entries; reply sends exactly the shown text; invalid issue URLs refused; TTLs set; eraser; no PII in logs (assert on the logger).

## Out of scope
- UI (T-110, T-111).

## Acceptance criteria
- [x] Scope 1–7.
- [x] `python3 infrastructure/deploy.py lint` and `--dry-run` pass.
- [x] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test
python3 infrastructure/deploy.py lint
tools/ci.sh
```

## Follow-ups
- **IP limit can be bypassed through the default execute-api endpoint.** The per-IP limit reads the address CloudFront appends to `X-Forwarded-For` (right-most entry that is not the immediate peer). A client calling `https://<api-id>.execute-api…` directly, bypassing CloudFront, can forge that header. This affects every route, not only contact; options: a secret origin header added by CloudFront and checked by the API, or a custom domain with the default endpoint disabled. New ticket.
- **Debounced notification count waits for the next message.** Messages that arrive inside the 10-minute window are counted and reported with the next notification, which is only sent when another message arrives later. A scheduled flush (EventBridge Scheduler → a small sender) would deliver the count without waiting. The admin tab's badge (`GET /api/admin/inbox/count`) is unaffected.
- **T-111:** the notification email links to `<site>/admin?tab=inbox`, so the Inbox tab's id should be `inbox`. The list response is `{ messages, cursor, newCount }`; the detail response includes `replies`, `expiresAt` and `sender: { kind, sub }`; `POST …/replies` returns `{ reply, email: { to, subject, text } }` (the exact email). `shared/contact.ts` has `ISSUE_LABELS`, `canonicalIssueUrl` and the limits for the dialog.
- **T-110:** the honeypot field is `website` (`HONEYPOT_FIELD`); both submit routes answer 200 `{ ref }` (also for the honeypot) and 400 `{ error: 'invalid_message', fields }` or 429 `rate_limited`. `POST /api/contact` needs the `x-og-request: 1` header (same-site check).
- **local-infra:** `InboxNotifyAddress`/`InboxReplyTo` are empty locally (template defaults), so local replies answer 503 until `local-infra/generate.py` gives them local values (e.g. addresses of the local mail catcher).

## Progress log

### 2026-12-09
Started from a clean worktree (no earlier work had been committed or left in the tree).

**Done**
- `shared/contact.ts`: topics (with priority and GitHub labels), statuses, limits, `validateContact` (normalizes CRLF, trims, lower-cases the email, refuses control characters and unknown technical-detail keys), honeypot field name, reference format (`C-` + 6 Crockford base-32), `canonicalIssueUrl` (exactly `https://github.com/<repo>/issues/<n>`, repository compared case-insensitively). Tests in `shared/test/contact.test.ts`.
- Flag `contact` (`removeWith: 'T-114'`); site flag names regenerated (`npm --prefix api run gen:flags`).
- `api/src/lib/inbox.ts` (table layout, client IP, daily salt, IP HMAC, rate buckets, emails, debounced notification) and `api/src/handlers/inbox.ts` (all routes), bundled as `dist/inbox`.
  - Submit: honeypot → 200 with a fake ref, nothing read, stored, counted or sent. The message and the rate counters (anonymous: `RATE#<hmac>` 5/hour; signed in: `USER#<sub>` 5/hour and 20/day; 48-hour TTL) are written in **one transaction**, so concurrent submissions can't exceed a limit and a refused one counts nothing. The salt (`SALT/<day>`, 32 random bytes, 48-hour TTL) is created once per day with a conditional put. Then the link-free acknowledgement (reference only, `Reply-To` the configured address) and the notification (topic + link to `/admin?tab=inbox`, at most one per 10 minutes, later ones counted); email failures are logged by error name and never lose the message.
  - Admin routes `auth: 'inbox:manage'`, flag `contact`; every change is one transaction with its audit entry (`inbox.open`, `inbox.update`, `inbox.reply`, `inbox.issue`; target `MSG#<ref>`; `targetSub` = sender when signed in). Audit entries never hold message text, notes text, reply text or emails (notes: `none`/`set`). Changes are conditional on the `updatedAt` seen (409 on a lost race). Viewing a `new` message opens it. Replies are recorded (`state: sending`) and audited before SES is called, then marked `sent` or `failed` (502); the email body is exactly the stored text. Closed → TTL 1 year, spam → 30 days, reopened → TTL removed.
  - List: newest first across statuses (or one status), optional topic filter, cursor that remembers each status partition's position; `newCount`; `GET /api/admin/inbox/count`.
- Eraser `inbox` (after `reviewer-decisions`, before `audit-pseudonymize`): deletes the messages with the user's `senderSub` (found through `by-sender`) with their replies, META last so a retry still finds them; and rewrites `authorSub` on replies the user wrote as an admin (found through their audit entries, PartiQL UPDATE that never creates an item).
- `infrastructure/api.yaml`: parameters `InboxNotifyAddress`, `InboxReplyTo` (both default empty) and `InboxIssueRepository` (default `cbreeves/observatorygrid`); `InboxTable` (data key, PITR 30 days, TTL `ttl`, deletion protection, GSIs `by-status` INCLUDE and `by-sender` KEYS_ONLY); `InboxLogGroup`; `InboxRole` (own table without DeleteItem/Scan, `by-status` index, flags by key, AUDIT# puts with the attribute list, SES from the domain identity and configuration set, usage counters, KMS via DynamoDB); `InboxFunction`, integration, 8 routes, invoke permission, throttling on the contact and reply routes, `InboxTableName` output, `inbox` in UsageRead's function names. `AuthRole` gains the erasure rights (Query/DeleteItem on `MSG#*`, the `by-sender` index, PartiQLUpdate of `authorSub` on `MSG#*`) and `INBOX_TABLE`.
- `deploy.py`: `--inbox-notify-address` / `--inbox-reply-to` for the `api` step (passed only when given; validated as an email or `''`); bootstrap creates `PERM#inbox:manage` granted to `admin`, maps the six Inbox routes to `inbox:manage` and `POST /api/contact/me` to `authenticated`. `infrastructure/README.md` updated to match (rule 6).
- Tests: `api/test/inbox.test.ts` (33): flag off → 404 everywhere with no reads; same-site header; storage without IP; honeypot; validation; full-length escaped body; IP limit, forged `X-Forwarded-For` prefixes, IP concurrency (12 at once → 5), daily salt rotation and TTLs; account limits per hour and day, account concurrency (9 → 5); refused submissions count nothing; debounce; email failures; 403 on every admin route without `inbox:manage` (including an admin without it) with no reads; 400/404 on references; open-on-view audit; list order, paging, filters, count; invalid cursors; status/retention TTLs; notes audit without text; invalid changes; 409 on a lost race; reply sends exactly the shown text, `Reply-To`, failed send, refusals (503 without Reply-To, spam, empty, too long); issue URL validation; no message text, email, name, IP, IP code, salt, notes or reply text in any log line (console mocked). `erasure.test.ts` extended with the Inbox table (order, fault/retry, deletion, `authorSub` pseudonym, other users' messages and signed-out messages kept). `test_api_iam.py`: Inbox erasure rights and a new `InboxRoleRights` class. `test_deploy_bootstrap.py`: the new permission, grants and route requirements, and that the lists match `api.yaml`.

**Verification**
- `npm --prefix api test`: 506 tests, 506 pass.
- `python3 infrastructure/deploy.py lint`: passes.
- `python3 infrastructure/deploy.py api authz-bootstrap --dry-run --inbox-notify-address ops@example.test --inbox-reply-to help@example.test --admin-email a@example.test`: the `api` step printed the expected commands (parameter overrides `ResearcherNoticeVersion=… InboxNotifyAddress=… InboxReplyTo=…`) without executing them; `authz-bootstrap` stopped, as designed, because the placeholder email is not a user. Note: the dry run's built-in read-only lookups (stack outputs, Cognito `list-users`) did reach AWS; nothing was changed. Not repeated.
- `tools/check.sh` and `tools/ci.sh`: all steps ok (`CI OK`; Python 142 tests; Checkov 148 passed, 0 failed; licenses OK; no new dependencies).

**Deviations and decisions (with reasons)**
- Successful submissions answer **200** `{ ref }` (not 201), so a bot can't tell the honeypot's answer from a real one (§4 specifies 200 for the honeypot).
- Rate limits: the anonymous route counts per source IP; the signed-in route counts per account (an account is the stronger identity, and a shared office IP should not block signed-in researchers). §4 lists both limits without saying which route applies which.
- Added a third parameter, `InboxIssueRepository` (with a default), for the issue-URL check (the ticket asks for validation "against the configured repository"); documented in the README.
- `authz.ts`: the audit-entry Put is factored out of `writeWithAudit` as `auditPut`; Inbox changes use it in their own transaction **without** bumping `CONFIG/VERSION` (they are not authorization data, so the authorizer's caches need not reload, and `InboxRole` needs no CONFIG write). `writeWithAudit` behaves as before.
- `http.ts`: `readJson` takes an optional maximum length; the contact and reply routes allow 32 KB because a 5000-character message with newlines or non-ASCII characters exceeds the 8 KB default once JSON-escaped.
- Existing tests updated, not loosened: `flags.test.ts` and `admin.test.ts` expected lists now include `contact` (the admin feature tests find flags by name instead of by position, and check `contact`'s removal ticket). `site/src/features/access.test.tsx`: the "flag name used as a value" pattern now ignores `id="…"` attributes, because the new flag name `contact` matched the `id="contact"` headings in `legal/Privacy.tsx` and `legal/Terms.tsx` (false positives; renaming the flag would contradict the design); a new test there shows the pattern still catches `'contact'` used as a value.
- The eraser also pseudonymizes `authorSub` on replies a deleted admin wrote (the ticket names deletion by `senderSub`; the design stores replies "with author", so the author is personal data like `reviewerSub`).

**For the human (T-114, deployment):** after deploying the API, run `python3 infrastructure/deploy.py api --inbox-notify-address <ops address> --inbox-reply-to <reply address>` (both must be sendable by SES), then `python3 infrastructure/deploy.py authz-bootstrap --admin-email <admin>` again so `inbox:manage`, its grant to `admin` and the new route requirements are written; until then the authorizer denies the Inbox and `POST /api/contact/me` routes. Turn on the `contact` flag only with T-110/T-111.

