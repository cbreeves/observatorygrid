---
id: T-111
title: Admin Inbox tab: list, badge, message view, reply, GitHub issue dialog
milestone: M14 Contact and Inbox
status: done
depends: [T-109, T-089]
size: M
model: sonnet
human_input: none
---
# T-111: Admin Inbox tab: list, badge, message view, reply, GitHub issue dialog

## Goal
Admins triage messages in an Inbox tab, reply, and turn a message into a public GitHub issue without leaking the sender's identity.

## Background
Design: `docs/design/contact-inbox.md` §6, decision 2 (public repository). The repository name comes from site configuration (e.g. `site/src/config.ts`), not literals in components.

## Scope
1. Inbox tab (access: flag `contact`, permission `inbox:manage`) with the `new` count badge, list, filters, paging.
2. Message view: plain-text rendering, technical details, sender, notes, replies thread, status actions, reply composer showing the exact email.
3. GitHub dialog: editable title/body/labels prefilled from the template without name, email, account or technical details; public-repository warning; URL-length meter and truncation; **Open on GitHub** (new tab, `rel="noopener noreferrer"`); paste-back URL field validated and saved.
4. Tests: identity never in the generated URL (even if the message contains the sender's email, it's left for the admin to edit, and a warning highlights emails found in the body); labels by topic; URL encoding; length limit; tab order and axe.

## Out of scope
- GitHub App integration.

## Acceptance criteria
- [x] Scope 1–4.
- [x] `npm --prefix site run lint:css` passes.
- [x] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix site test
tools/ci.sh
```

## Follow-ups
-

## Progress log
- 2026-12-09: Resumed an interrupted run. Reviewed the existing work (Inbox tab, `inbox.ts` helpers, `site/src/config.ts` repository setting, nav entry with flag `contact` + permission `inbox:manage`, count badge via `Tabs` `badge`) and found it complete but untested. Added `site/src/admin/inbox.test.ts` (identity never in the URL, sender email in the message left in the body with a warning, labels by topic, URL encoding, length limit/truncation) and `inbox-tab.test.tsx` (badge and access, list/filters, tab order, axe, plain-text rendering, status change, reply preview and send, GitHub dialog: public warning, link attributes, identity block, paste-back validation and save).
  Verification: `npm --prefix site test` 298 passed; `npm --prefix site run lint:css` ok; `tools/ci.sh` CI OK.
  Deviation: the dialog also disables **Open on GitHub** while the draft contains the sender's own email, name or account id (stricter than the ticket's warning; other emails only warn).
