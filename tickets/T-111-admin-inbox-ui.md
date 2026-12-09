---
id: T-111
title: Admin Inbox tab: list, badge, message view, reply, GitHub issue dialog
milestone: M14 Contact and Inbox
status: todo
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
- [ ] Scope 1–4.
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
