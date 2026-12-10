---
id: T-067
title: Admin Requests tab: moderation
milestone: M9 Science requests
status: done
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
- [x] Scope 1–2 with tests.
- [x] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix site test
tools/ci.sh
```

## Follow-ups
- `GET /api/admin/requests` (T-063) returns no researcher display name or commitment count; the tab shows `ownerName`/`commitments` when present and a dash otherwise. Add both to the API's admin view.

## Progress log

- 2026-12-09: Added the `admin.requests` registry entry (flag `requests`, permission `requests:moderate`), `RequestsTab` (table, status filter, unpublish dialog with required reason; row updates from the response and shows the reason) and `requests-tab.test.tsx` (visibility by flag/permission, filter, unpublish sends the trimmed reason, API error keeps the dialog open). `npm --prefix site test` 313 passed; `tools/ci.sh` OK. Deviation: researcher and commitments columns show a dash until the API provides them (see Follow-ups).
