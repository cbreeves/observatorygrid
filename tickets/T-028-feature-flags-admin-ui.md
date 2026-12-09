---
id: T-028
title: Admin UI: Features tab
milestone: M4 Feature flags
status: done
depends: [T-027, T-026]
size: S
model: sonnet
human_input: none
---
# T-028: Admin UI: Features tab

## Goal
A Features tab in the admin UI where an admin turns each defined flag off, on for chosen roles, or on for everyone.

## Background
Design: `docs/design/feature-flags.md` §6 (UI). API from T-027; the tab is registered in the navigation registry (T-026) with `access: { permission: 'admin' }`.

## Scope
1. One row per declared flag: name, description, current state (with roles), last change (who, when), and the removal ticket.
2. **State control:**
   - off / roles (multi-select from existing roles) / everyone;
   - `everyone` is disabled, with the precondition's reason, while it fails;
   - a confirmation naming the effect, e.g. "Researchers will be visible to everyone", "Usage counting will turn off for everyone", or "Researchers will be visible to members of beta".
3. **Stale states:** listed separately with Delete.
4. **After a change,** show that it takes effect within about 10 seconds, and refresh the admin's own features (`/api/me`), so their UI updates.
5. **Tests (Vitest):**
   - rendering of each state;
   - the precondition-disabled control;
   - confirmation texts;
   - the request bodies;
   - stale deletion;
   - the tab registered in `nav.ts` and visible only with `admin`.

## Acceptance criteria
- [x] Tab as above, with tests.
- [x] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix site test
tools/ci.sh
```

## Follow-ups
- An existing admin test (`users: effective permissions are marked by source…` in `admin.test.tsx`) failed intermittently (about 1 run in 4, dialog not found), also before the Features tests existed in that run; it looks timing-dependent in `openUser`. Worth a separate look.

## Progress log

- 2026-12-09: The interrupted run had left nothing, so this was done from scratch. Added `site/src/admin/FeaturesTab.tsx` (a row per declared flag with description, state and roles, last change, removal ticket; off/roles/everyone radios with a role picker; `everyone` disabled with the API's `everyoneBlockedReason`; confirmation naming the effect plus "within about 10 seconds"; stale states listed separately with Delete). Registered it in `features/nav.ts` (`admin.features`, `access: { permission: 'admin' }`) and in `AdminPage`. Added `refreshAccount()` to `AuthContext` (reloads `/api/me`), called after every change so the admin's own features update. Tests in `admin.test.tsx` (rendering, precondition-disabled control, confirmation texts, request bodies, stale deletion, `/me` refresh) and `access.test.tsx` (tab registered, admin only); updated the tab-list expectations in two existing tests. Test flag names are fake because the "no direct flag names" lint greps `site/src`.
- Verify: `npm --prefix site test` passes (124 tests); `tools/ci.sh` prints CI OK. No deviations.
