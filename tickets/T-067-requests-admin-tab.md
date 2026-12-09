---
id: T-067
title: Admin Requests tab: moderation
milestone: M9 Science requests
status: todo
depends: [T-063]
size: S
model: sonnet
human_input: none
---
# T-067: Admin Requests tab: moderation

## Goal
Admins (with `requests:moderate`) can see published requests and unpublish one with a reason.

## Background
Design: `docs/design/science-requests.md` §3.6 (unpublish) and §9. API: T-063 Scope 4. Admin tab registry in `site/src/features/nav.ts` and `AdminPage.tsx`; UI primitives per `docs/design/ui.md`.

## Scope
1. Tab **Requests** (`access: { feature: 'requests', permission: 'requests:moderate' }`): a compact table (title, science case, researcher display name, status, published, commitments), filter by status.
2. **Unpublish** in a confirmation dialog with a required reason.
3. Tests: tab visibility by permission and flag; unpublish sends the reason and updates the row.

## Out of scope
- Editing requests as an admin.

## Acceptance criteria
- [ ] Scope 1–2 with tests.
- [ ] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix site test
tools/ci.sh
```

## Follow-ups
-

## Progress log
