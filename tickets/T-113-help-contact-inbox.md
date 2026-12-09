---
id: T-113
title: Help: contacting us; admin Inbox
milestone: M14 Contact and Inbox
status: todo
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
