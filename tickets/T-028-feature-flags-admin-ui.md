---
id: T-028
title: Admin UI: Features tab
milestone: M4 Feature flags
status: todo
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
- [ ] Tab as above, with tests.
- [ ] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix site test
tools/ci.sh
```

## Follow-ups
-

## Progress log
