---
id: T-137
title: Site clean-up: PageHeader everywhere, legacy CSS, admin primitives, title= allow-list
milestone: M17 Follow-ups and hardening
status: todo
depends: []
size: M
model: sonnet
human_input: none
---
# T-137: Site clean-up: PageHeader everywhere, legacy CSS, admin primitives, title= allow-list

## Goal
Finish moving the site onto the UI primitives so every screen has the Help link and the old styles can go.

## Background
Sources: T-086 #2, T-086 #3, T-090 #2, T-036 #2, T-036 #4, T-037 #1, T-051 #2. Design: `docs/design/ui.md`. Read the full text of each source follow-up in that ticket's `## Follow-ups` section before starting.

## Scope
1. Move the remaining bare-`<h1>` screens (Profile, Landing, `/terms`, `/privacy` and the other legal pages, PostPage, NotFound) onto `PageHeader`.
2. Remove the `title=` allow-list entries in `site/src/ui/no-title-attr.test.ts` as their screens are fixed (all of them, if possible).
3. Move `.admin-table` and `.admin-tabs` users (InboxTab, ResponsesPanel, RequestsTab, AdminPage) onto the table and Tabs primitives; migrate the legacy `.form/.actions/.panel/.hint/.error/.info` users, then delete those classes from `primitives.css`.
4. Build the admin chunk test with `NODE_ENV=production` (as `gallery.test.tsx` does).
5. Move `site/src/admin/usage/metricWindow.ts` into `shared/` and use it from both sides.
6. Keep stylelint, keyboard and axe tests green; no visual regressions in `/dev/ui`.

## Out of scope
- Anything not listed above: put it under Follow-ups.

## Acceptance criteria
- [ ] All items done; legacy classes deleted; `tools/ci.sh` passes.

## Verify
```bash
npm --prefix site run lint:css && npm --prefix site test -- --run
tools/ci.sh
```

## Follow-ups
-

## Progress log
