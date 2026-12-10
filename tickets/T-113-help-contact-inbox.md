---
id: T-113
title: Help: contacting us; admin Inbox
milestone: M14 Contact and Inbox
status: done
depends: [T-110, T-111, T-087]
size: S
model: sonnet
human_input: none
---
# T-113: Help: contacting us; admin Inbox

## Goal
The contact form and the Inbox explain themselves with tips and articles, and have tested tab order.

## Background
Help design: `docs/design/help.md`. Feature design: `docs/design/contact-inbox.md`. Articles carry the `contact` flag (and `inbox:manage` for the admin article) in `access`.

## Scope
1. Articles: Contacting us (topics, what to include, technical details, response expectations, privacy requests); admin-only: Working the Inbox (triage, replies, turning a message into a public GitHub issue safely).
2. Tips on the form and dialog fields; `routes` set.
3. Tests: access, tip keys, tab order and axe.

## Out of scope
- Changing the feature.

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
-

## Progress log

### 2026-12-09
- Added articles `contacting-us` (Getting started; route `/contact`; access `contact` flag) and `admin-inbox` (Administration; route `/admin`; access `contact` flag + `inbox:manage`), registered in `site/src/help/index.ts`. Both are drafts for the human review in T-092; the response-time text deliberately promises no reply time.
- Glossary tips (`contact-topic`, `contact-email`, `inbox-notes`, `inbox-reply`, `issue-public`, `issue-url`) wired to `Field` on the contact form, notes, reply and GitHub issue dialog.
- Tests: new `site/src/help/contact-help.test.tsx` (access, search, not-found, tip keys and anchors, tab order and axe on the form, message view and dialog). Updated the Contact tab-order test for the new ⓘ stops, and the Administration-area list in `admin-help.test.tsx` to include `admin-inbox` (an added article, no check loosened).
- Verified: `npm --prefix site test` (317 passed), `lint:css`, `tools/ci.sh` OK.
- Deviation: no tip on "Include technical details" or the status filter (`CheckField` and toolbar labels have no tip support; changing the UI is out of scope). The checkbox keeps its inline hint.
