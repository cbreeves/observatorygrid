---
id: T-110
title: Contact form UI and links
milestone: M14 Contact and Inbox
status: done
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
- [x] Scope 1–3.
- [x] `npm --prefix site run lint:css` passes.
- [x] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix site test
tools/ci.sh
```

## Follow-ups
- Add `/contact` to the usage beacon routes and the API page allow-list when the form is released (like `/help`).
- T-113 should add the "contacting us" help article; the help links here are plain links, not an article.

## Progress log

- 2026-12-09: Built `/contact` (`site/src/pages/Contact.tsx`, route behind the `contact` flag via `ContactGate`; not-found when off). Signed-in senders post to `/contact/me` with the account email read-only ("Use a different address" unlocks it), signed-out to `/contact`. Validation uses `shared/contact.ts`; server field errors, 429 and other errors are shown. Technical details are opt-in with a full "Exactly what will be sent" preview (page, app version via a Vite `__APP_VERSION__` define from package.json, browser, screen). Honeypot `website` is off-screen, `aria-hidden`, `tabIndex=-1`. Success state shows the reference and what happens next. Links via `ContactLink` and a `footer` nav entry (flag-gated): footer, help panel, help center, not-found page. Tests: `pages/Contact.test.tsx`, `features/ContactLink.test.tsx`; adjusted mocks in `keyboard.test`, `PolicyLinks.test` (footer now reads access state) and `beacon.test` (`/contact` not counted yet). Verify: `npm --prefix site test` 280 pass, `lint:css` ok, `tools/ci.sh` CI OK. No deviations.
