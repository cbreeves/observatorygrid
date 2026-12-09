# Contact form and admin Inbox

Status: **approved plan** (2026-12-09); the Privacy Policy row in §7 is a draft that T-108 approves. Tickets T-108–T-114.

## 1. Goal

Anyone can send a help question, bug report, idea or data request from the site. Messages are stored privately; admins work through them in an **Inbox** tab, reply by email, and can turn one into a **GitHub issue** after editing exactly what will be published.

## 2. Decisions (2026-12-09)

1. **Anyone may send**, signed in or not (people locked out of their account need help most). Anonymous senders give a reply email.
2. **GitHub issues by prefilled link, no token.** The button opens `https://github.com/<repo>/issues/new?title=…&body=…&labels=…` built from an edited preview; the admin submits on GitHub and records the issue URL. No secrets, no IAM, nothing posted automatically. The repository (`cbreeves/observatorygrid`) is **public**: the sender's name, email and account are **never** included, and the preview warns that everything in it becomes public.
3. **Replies by email** from the Inbox through SES (transactional, existing sender), `Reply-To` an operations address; replies are kept on the message and audited. The sender's answers arrive at the operations mailbox, not in the Inbox (no inbound email processing).
4. **Spam:** rate limits and a honeypot field; no CAPTCHA (a third-party service with its own privacy terms).

## 3. Form (`/contact`)

- Linked from the footer, the help panel and the help center (`docs/design/help.md`), and from error pages ("Something went wrong? Tell us").
- Fields: **topic** (`help`, `bug`, `feedback`, `privacy` (data requests), `account` (account or researcher questions), `other`), **subject** (≤ 120), **message** (≤ 5000), **email** (required when signed out; prefilled and read-only from the account when signed in, with "use a different address" allowed), optional **name**.
- **Technical details** (off by default): the page the user came from, app version, browser and screen size, shown in full before sending.
- After sending: a reference (`ref`, e.g. `C-7K2QX`), what happens next, and an acknowledgement email to the sender (link-free, no copy of the message).
- Privacy topic note: links to account deletion and the Privacy Policy; such messages are tagged for priority.

## 4. API

- `POST /api/contact` (public route, flag `contact`): anonymous submissions. `POST /api/contact/me` (`auth: 'authenticated'`, flag `contact`): signed-in submissions, stores `senderSub`. Both validate with shared rules (`shared/contact.ts`), reject the honeypot silently (200 with a fake ref, nothing stored), and apply **rate limits**: per signed-in user 5/hour and 20/day; per source IP 5/hour, keyed by an HMAC of the IP with a daily random salt, stored with a 48-hour TTL (the IP itself is never stored or logged).
- Admin routes (`inbox:manage`, granted to role `admin` by bootstrap; flag `contact`):
  - `GET /api/admin/inbox?status=&topic=&cursor=` (newest first), `GET /api/admin/inbox/count` (new messages, for the tab badge);
  - `GET /api/admin/inbox/{id}`;
  - `PUT /api/admin/inbox/{id}` (status `new` → `open` → `closed`, or `spam`; notes ≤ 4000);
  - `POST /api/admin/inbox/{id}/replies` (`{ body }` ≤ 5000 → SES email to the sender; stored with author and time);
  - `PUT /api/admin/inbox/{id}/issue` (`{ url }` must match `https://github.com/<repo>/issues/<n>`).
  - Every change is audited in the same transaction (`authorization.md`).
- Viewing a `new` message as an admin moves it to `open`.
- **Notification:** an email to the operations address on each new message (topic and link only), at most one per 10 minutes (later ones summarized as a count).

## 5. Storage

`InboxTable`: `pk = MSG#<id>`, `sk = META` | `REPLY#<ts>#<id>` | `NOTE#…` (or notes on META); `pk = RATE#<hmac>|USER#<sub>`, `sk = <hour>` (TTL); GSI `by-status` (`status`, `createdAt`); GSI `by-sender` (`senderSub`, `createdAt`) for erasure. Encrypted with the data key, PITR. **Retention:** `closed` and `spam` messages get a TTL of one year after closing (spam: 30 days). **Erasure:** deleting an account deletes messages with that `senderSub` (a new eraser); messages sent signed out can't be linked to an account and follow retention.

Function `InboxFunction` (least privilege: `InboxTable`, SES send from the configured identity, `AuthzTable` read for flags as other functions). Parameters: `InboxNotifyAddress`, `InboxReplyTo` (in `deploy.py` and `infrastructure/README.md`).

## 6. Admin Inbox tab

- Tab **Inbox** with a count badge of `new` messages; list (topic, subject, sender kind (account/anonymous), age, status), filters, newest first.
- Message view: subject, topic, message (plain text, never HTML), technical details if sent, sender (email; account link if signed in), notes, replies thread, status buttons, **Reply** composer (shows the exact email), and **Create GitHub issue**.
- **GitHub dialog:** title (subject), body (message text with a template: topic, "Reported through the ObservatoryGrid contact form", ref; no name, email, account, or technical details unless the admin adds them), labels by topic (`bug`, `enhancement`, `question`), a prominent "This repository is public" warning, and a length meter (the URL must stay under ~8000 characters; longer bodies are truncated with a note). **Open on GitHub** opens the prefilled page in a new tab; afterwards the admin pastes the issue URL, which is validated and recorded (shown on the message, audited). The repository comes from site configuration, not a literal in components.

## 7. Privacy Policy row (draft; T-108 approves)

> **Messages you send us**, through the contact form. Your message, topic, the email address you give (and your account, if you're signed in), and technical details only if you choose to include them. Used to answer you and improve the service. Admins read them; we may publish a description of a problem as a public GitHub issue, without your name, email or account. Closed messages are deleted after one year; deleting your account deletes the messages sent while signed in. To prevent abuse we briefly keep a one-way code derived from your IP address (deleted within 48 hours), never the address itself.

## 8. Not in this plan

Attachments and screenshots; inbound email into the Inbox; assigning messages to specific admins; GitHub App integration (decision 2 can be revisited); abuse reports on specific responses (moderation has its own path).

## 9. Tickets

| # | Title | Depends | Model |
| --- | --- | --- | --- |
| T-108 | Approve the contact Privacy Policy row (human) | — | — |
| T-109 | Inbox API: table, public and signed-in submit, rate limits, admin routes, replies, issue link, notifications, retention, eraser, flag | — | opus |
| T-110 | Contact form UI and links | T-109, T-087 | sonnet |
| T-111 | Admin Inbox tab: list, badge, message view, reply, GitHub issue dialog | T-109, T-089 | sonnet |
| T-112 | Apply the approved Privacy Policy row | T-108, T-060 | sonnet |
| T-113 | Help: contacting us; admin Inbox | T-110, T-111, T-087 | sonnet |
| T-114 | Deploy contact and Inbox, and check (human) | T-110, T-111, T-112 | — |
