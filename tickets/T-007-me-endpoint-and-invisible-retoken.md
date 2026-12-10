---
id: T-007
title: GET /api/me and invisible re-token in the site
milestone: M1 Authorization
status: done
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
- [x] `GET /api/me` works, with a test.
- [x] Every behaviour in Scope 3 implemented and tested.
- [x] `tools/ci.sh` runs the site tests, and passes.

## Verify
```bash
npm --prefix site test
tools/ci.sh
```

## Follow-ups
-

## Progress log

### 2026-12-09
- API: `GET /api/me` in `api/src/handlers/profile.ts` (`auth: 'authenticated'`) returns `{ sub, permissions }` (sorted) from the authorizer context; `GetMeRoute` added to `infrastructure/api.yaml` with `JweAuthorizer`. `deploy.py` already seeds the `GET /api/me` → `authenticated` requirement, so no deploy doc change. Test: `api/test/me.test.ts`.
- Site: added devDependencies vitest, jsdom, @testing-library/react (all MIT), `npm test`, `site tests` steps in `tools/ci.sh` and `tools/check.sh`.
- `site/src/auth`: `ApiError.authorizerRejection` (401/403 without `error`), `NoAccessError` (`no_access`, "You don't have access to this"); `call()` retries only authorizer rejections once after refresh; `accept()` no longer awaits the profile, which loads together with `/api/me` in the background (`loadAccount`); context exposes `permissions` and `has(p)`. Sign-out only on refresh 401/404 (unchanged).
- Tests: `site/src/auth/AuthContext.test.tsx` (7 tests: all five required cases plus /me loading and sign-out on refresh failure).
- Verification: `npm --prefix site test` pass; `tools/ci.sh` → CI OK.
- Deviations: none. Pages already display `err.message` from `call()` failures, so the no-access text appears in place of the action's result; no new UI added.
