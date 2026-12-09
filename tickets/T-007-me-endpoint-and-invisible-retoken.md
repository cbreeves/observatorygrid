---
id: T-007
title: GET /api/me and invisible re-token in the site
milestone: M1 Authorization
status: todo
depends: [T-002, T-003]
size: M
model: sonnet
human_input: none
---
# T-007: GET /api/me and invisible re-token in the site

## Goal
The site knows the caller's permissions, and when the authorizer rejects a stale token, the site gets a new one and repeats the call without the user noticing anything but a slower click.

## Background
Design: `docs/design/authorization.md` §4.1 (the requirements list is the spec), §4.3, §9 (`GET /api/me`). The site has no test runner yet; this ticket adds one.

## Scope
1. API: `GET /api/me` on the profile function (`auth: 'authenticated'`, route in `api.yaml` with the authorizer) → `{ sub, permissions: string[] }` from the authorizer context.
2. Site test runner: add Vitest (MIT) and, if needed, `@testing-library/react` (MIT) and `jsdom` (MIT) as devDependencies of `site/`, with an `npm test` script. Add a `site tests` step to `tools/ci.sh` (after `site build`) and to `tools/check.sh` (site area).
3. `site/src/auth/`:
   - **retry only authorizer rejections:** a 401/403 whose body has no `error` field. A 403 with `error` (from a handler) is thrown as it is and never repeated;
   - **`refresh()` resolves with the new token before the profile reload,** which no longer sits in the waiting path;
   - **after a repeated rejection,** throw a distinguishable `no_access` error. Pages show "You don't have access to this" in place of the action. No sign-out;
   - **sign out only** when `/api/auth/refresh` itself fails with 401/404 (as today);
   - **load `/api/me`** after sign-in and each refresh, and expose `permissions` and `has(p)` from the auth context.
4. Tests (Vitest, `fetch` stubbed):
   - stale token → one refresh, the call repeated, success, no state change visible to the page;
   - a handler 403 is not repeated;
   - a repeated rejection gives `no_access` and does not sign out;
   - concurrent calls share one refresh;
   - the profile reload doesn't delay the repeated call.

## Out of scope
The admin UI (T-008) and usage beacons (T-012).

## Acceptance criteria
- [ ] `GET /api/me` works, with a test.
- [ ] Every behaviour in Scope 3 implemented and tested.
- [ ] `tools/ci.sh` runs the site tests, and passes.

## Verify
```bash
npm --prefix site test
tools/ci.sh
```

## Follow-ups
-

## Progress log
