---
id: T-008
title: Admin UI: permissions, roles, users, routes, audit
milestone: M1 Authorization
status: done
depends: [T-005, T-006, T-007]
size: L
model: sonnet
human_input: none
---
# T-008: Admin UI: permissions, roles, users, routes, audit

## Goal
An `/admin` area of the site where an admin manages permissions, roles, users and route requirements, and reads the audit log.

## Background
Design: `docs/design/authorization.md` §9 (UI). The API is from T-005 and T-006; permissions in the site come from T-007. Usage (T-015) adds a tab later, so build the tabs so that adding one is a small change.

## Scope
1. A lazy-loaded route `/admin` (`React.lazy`), so the admin code is a separate chunk that other visitors never download. It is reachable if the user has `admin` or `usage:read`; tabs are shown by permission (all of these need `admin`). Anyone else gets the not-found page. The header shows an "Admin" link only to those users; this is a convenience only, as the server enforces access.
2. Tabs:
   - **Permissions:** list with descriptions and usage counts; create; edit the description; retire (shows the uses when refused);
   - **Roles:** list with permissions; create (name, description); edit the description and permissions; delete (disabled with the reason while it has members, and always for `admin`);
   - **Users:** search by email; detail with roles, direct grants, effective permissions (marked by source) and MFA; edit roles and grants; "Revoke access now"; "Sign out everywhere";
   - **Routes:** every API route with its requirements; unmapped routes highlighted at the top; edit requirements (with `admin` locked on admin routes); stale requirements listed for removal;
   - **Audit:** month picker, newest first, actor and target shown by name (looked up live) or as `deleted-user-…`.
3. **Confirmation dialog** for every change, naming its effect, e.g. "3 users will gain `observations:submit`", or "Alice will lose `admin`". Actions the API would refuse (lockout rules) are disabled with the reason shown. API errors are shown in place, and input is never lost.
4. **Look:** the site's existing styles (`site/src/styles.css`, the dark theme); no new UI library. Usable with the keyboard; labels on all inputs.
5. **Tests (Vitest):**
   - tab visibility by permission;
   - each confirmation's text;
   - disabled actions with reasons;
   - error display keeps the input;
   - the lazy chunk is not in the main bundle (check the build output).

## Out of scope
The Usage tab (T-015) and API changes (report them under Follow-ups).

## Acceptance criteria
- [x] All tabs and actions in Scope 2–3 work against the API, with tests.
- [x] The admin chunk is separate from the main bundle.
- [x] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix site test
npm --prefix site run build
tools/ci.sh
```

## Follow-ups
- API: `GET /api/admin/roles` could return a member count so the UI can disable "Delete" for roles with members up front; today the UI learns it from the server's `has_members` refusal and then disables the button.
- API: `GET /api/admin/audit` could return the actor's and target's email/name (or a bulk user lookup) instead of one `GET /users/{sub}` per distinct person (each is several Cognito calls).
- `tools/check.sh` site typecheck runs `npm --prefix site exec -- tsc -b`, which looked for `tsconfig.json` in the repo root here and failed; `npm --prefix site run build` (tsc -b) works. Not investigated further.
- Usage tab (T-015): add an entry to `TABS` in `site/src/admin/AdminPage.tsx` with `needs: 'usage:read'`.

## Progress log

### 2026-12-09 (Sonnet 5.5)
- The earlier run had left no changes in the worktree; implemented from the ticket.
- Added `site/src/admin/` (lazy `AdminPage` with a `TABS` registry; Permissions, Roles, Users, Routes, Audit tabs; shared confirmation dialog, guarded (disabled-with-reason) buttons, check lists). `/admin` route in `App.tsx` via `React.lazy` (guard: `admin` or `usage:read`, others get NotFound); "Admin" link in `Header.tsx` for those users; admin styles in `styles.css`.
- `auth/api.ts`: `ApiError` now carries the parsed error `body` (needed to show the `uses` of a refused retire). `AuthContext` exposes `sub` from `/api/me` (needed to disable self-lockout actions).
- Tests: `site/src/admin/admin.test.tsx` (tab visibility, confirmation texts, disabled actions with reasons, errors keep input, audit name lookup incl. `deleted-user-…`, and a programmatic Vite build asserting the admin modules are in a non-entry chunk).
- Deviation: `site/src/usage/beacon.test.tsx` asserted every `<Route path>` in App.tsx is a counted page in the API allow-list. `/admin` is excluded from that check (like `*`): it is a private area that should not be counted, and adding it to the API allow-list is an API change outside this ticket. This is a narrow, documented exception, not a loosened check for other routes.
- Verification: `npm --prefix site test` (31 passed), `npm --prefix site run build` (separate `AdminPage-*.js` chunk, 25 kB), `tools/ci.sh` → CI OK.
