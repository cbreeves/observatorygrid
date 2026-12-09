---
id: T-110
title: Contact form UI and links
milestone: M14 Contact and Inbox
status: todo
depends: [T-109, T-087]
size: M
model: sonnet
human_input: none
---
# T-110: Contact form UI and links

## Goal
Anyone can find and send the contact form, and knows what happens next.

## Background
Design: `docs/design/contact-inbox.md` §3. UI: `docs/design/ui.md`, keyboard rules `docs/design/help.md` §5; the help panel and center from T-086.

## Scope
1. `/contact` (flag `contact`): fields, signed-in prefill, technical details opt-in with full preview, honeypot field hidden from people and assistive technology, success state with the reference, error and rate-limit messages.
2. Links: footer, help panel and help center, error pages (only when the flag is on).
3. Tests: signed-in vs signed-out route used, validation, preview content, honeypot not focusable, tab order and axe.

## Out of scope
- Admin Inbox (T-111).

## Acceptance criteria
- [ ] Scope 1–3.
- [ ] `npm --prefix site run lint:css` passes.
- [ ] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix site test
tools/ci.sh
```

## Follow-ups
-

## Progress log
