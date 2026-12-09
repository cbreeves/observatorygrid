---
id: T-008
title: Admin UI: permissions, roles, users, routes, audit
milestone: M1 Authorization
status: todo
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
- [ ] All tabs and actions in Scope 2–3 work against the API, with tests.
- [ ] The admin chunk is separate from the main bundle.
- [ ] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix site test
npm --prefix site run build
tools/ci.sh
```

## Follow-ups
-

## Progress log
