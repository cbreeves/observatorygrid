---
id: T-109
title: Inbox API: table, submit, rate limits, admin routes, replies, issue link, notifications, retention, eraser, flag
milestone: M14 Contact and Inbox
status: todo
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
- [ ] Scope 1–7.
- [ ] `python3 infrastructure/deploy.py lint` and `--dry-run` pass.
- [ ] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test
python3 infrastructure/deploy.py lint
tools/ci.sh
```

## Follow-ups
-

## Progress log
