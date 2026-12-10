---
id: T-114
title: Deploy contact and Inbox, and check (human)
milestone: M14 Contact and Inbox
status: todo
depends: [T-110, T-111, T-112]
size: S
human_input: required
---
# T-114: Deploy contact and Inbox, and check (human)

## Goal
The contact form and Inbox are live and behave as designed.

## Background
Design: `docs/design/contact-inbox.md`. Replies to arbitrary addresses need SES production access (`MANUAL-TODOS.md`, `infrastructure/README.md` "SES production access").

## Scope
1. Deploy: `python3 infrastructure/deploy.py api --review` (look at `InboxTable`, `InboxFunction` IAM, the two parameters), then `api` (with `InboxNotifyAddress` and `InboxReplyTo`), `authz-bootstrap --admin-email <you>`, `site`.
2. Flag off: no contact links; the routes 404.
3. Turn `contact` on, then:
   - [ ] Signed out: send a bug report; get the reference and the acknowledgement email; the operations address gets a link-only notification.
   - [ ] Signed in: send a help question; email prefilled.
   - [ ] Send 6 messages quickly: the 6th is refused with a clear message.
   - [ ] Inbox: badge shows the count; opening moves it to open; add a note; reply (the sender receives exactly the shown text, Reply-To is the operations address).
   - [ ] Create GitHub issue: the preview has no name, email or account; open on GitHub, submit, paste the URL back; it's shown and audited.
   - [ ] A non-admin gets 403/404 on `/api/admin/inbox`.
   - [ ] In the console, `InboxTable` holds no IP addresses.
   - [ ] Delete the signed-in test account: its message is gone.
4. Record results below; `tools/tickets/tickets.py set T-114 done`.

## Out of scope
- Attachments, inbound email.

## Acceptance criteria
- [ ] All checks pass.

## Verify
```bash
# see Scope
```

## Follow-ups
-

## Progress log
