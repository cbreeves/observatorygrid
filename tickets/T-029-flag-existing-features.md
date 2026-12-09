---
id: T-029
title: Put usage counting and researcher applications behind flags
milestone: M4 Feature flags
status: done
depends: [T-025, T-026, T-018, T-021]
size: M
model: sonnet
human_input: none
---
# T-029: Put usage counting and researcher applications behind flags

## Goal
Usage counting and researcher applications ship dark: absent from the UI and rejected by the API until their flags are turned on.

## Background
Design: `docs/design/feature-flags.md` §7 (what each flag covers) and §4–§5 (how). The work being flagged is from T-011, T-012, T-017, T-018 and T-021, all merged before this ticket starts. T-022 (the Researchers tab) builds on T-026 and registers its own tab with the `researchers` flag.

## Scope
1. **`usage-counting`:**
   - `POST /api/usage/view` declares `flag: 'usage-counting'`;
   - the site beacon (T-012) sends nothing unless `canSee({ feature: 'usage-counting' })`.
   The Usage tab and read API stay as they are, gated by `usage:read` only.
2. **`researchers`:**
   - every applicant route (T-017) and review route (T-018) declares `flag: 'researchers'`;
   - `/researcher` is the left nav's **Research Application** item (`place: 'left'`, `access: { feature: 'researchers', permission: 'authenticated' }`, already registered by T-026); the profile's "Researcher status" link (T-021) becomes a `profile` registry entry with the same access; the route is gated. Remove any other link to `/researcher` that T-021 added outside the registry.
3. **Check for strays:** search `site/src` for any other link to `/researcher` or the beacon, and gate it.
4. **Consistency test:** add the "every declared flag is used by a route or a nav entry" check (T-025 Scope 7).
5. **Tests:**
   - with each flag off, its routes return 404 and its UI is absent;
   - with each flag on (`everyone`, and `roles` for a member), the routes work and the UI appears;
   - the beacon sends nothing with `usage-counting` off.

## Acceptance criteria
- [x] Both flags cover exactly what §7 lists, with the tests in Scope 5.
- [x] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test
npm --prefix site test
tools/ci.sh
```

## Follow-ups
- `site/src/admin/admin.test.tsx` failed once in a full run ("tabs are shown by permission", `getByRole('dialog')` timing) and passed on three reruns: possibly flaky.

## Progress log

- 2026-12-09: Resumed an interrupted run that had left no changes; did the whole ticket.
  - API: `flag: 'usage-counting'` on `POST /api/usage/view`; `flag: 'researchers'` on the four applicant routes and four review routes. `usage-collect.ts` gains `createHandler(flags?)` so tests inject flag states. Infrastructure already granted `FLAG#` reads to the usage collector (T-025), so no template change.
  - Site: beacon sends only when `canSee({ feature: 'usage-counting' })`; `/researcher` route wrapped in `<Gate item="researcher">` (not-found otherwise); the profile "Researcher status" link was already the `profile.researcher` registry entry (T-026), and no other link to `/researcher` exists outside the registry (checked `site/src`; the Usage tab/read API are untouched). Deviation: removed the profile status line's `isDraftVersion` hide, since the flag now covers it and a `roles` beta must be able to try it against a draft notice (design §3).
  - Tests: API route 404s with `researchers` off (all 8 routes), on; usage 404 for off/unset/roles-anonymous, counted for `everyone`; "unused flag" consistency test in `api/test/routes.test.ts`; site beacon off/on, `/researcher` route off/on, profile link off. Existing researcher tests now pass `features: 'researchers'`.
  - Verify: `npm --prefix api test` (309 pass), `npm --prefix site test` (121 pass), `tools/ci.sh` → CI OK. Needed `npm ci` in api and site first (worktree had no node_modules).
