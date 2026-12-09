---
id: T-025
title: Feature flags: registry and server enforcement
milestone: M4 Feature flags
status: todo
depends: [T-001, T-002, T-003, T-007]
size: M
model: opus
human_input: none
---
# T-025: Feature flags: registry and server enforcement

## Goal
Features can be turned off, on for chosen roles, or on for everyone, without a deploy. An API call to a feature that is off for the caller is rejected as if the route didn't exist, and the site can learn which features are on for the current user.

## Background
Design: `docs/design/feature-flags.md` §2 (registry), §3 (states, preconditions), §4 (enforcement), §5 (what the site is told). Config cache and audit are from T-001; middleware from T-002; authorizer from T-003; `/api/me` from T-007.

## Scope
1. `api/src/lib/flags.ts`:
   - the `FLAGS` registry with `usage-counting` and `researchers` as in §2 (`removeWith`, `everyoneRequires`);
   - `isEnabled(flag, caller)` per §4;
   - the precondition check `researcherNoticeInEffect` (from env `RESEARCHER_NOTICE_VERSION`; true unless it ends in `-draft`);
   - `FLAG#` states read through the existing versioned cache in `lib/authz.ts` (no separate polling).
2. Authorizer: evaluate every declared flag for the caller and add `features` (space-separated, enabled only) and `groups` to the context.
3. Middleware: a route option `flag`. If the flag is off for the caller, return 404 `{ error: 'not_found' }`, before the permission check. Authorizer routes read `features` from the context; public routes evaluate as an anonymous caller (only `everyone` counts) through the cached reader.
4. Routes:
   - `GET /api/features` (public, on the profile function; `cache-control: public, max-age=30`; no cookies read or set) → `{ features: string[] }` of `everyone` flags;
   - `GET /api/me` also returns `features`;
   - add both to `api.yaml`. `GET /api/features` has no authorizer, and its throttle is the default.
5. IAM: read access to `AuthzTable` (`GetItem`/`Query`, through the cache's queries) only for functions that serve flagged public routes (usage collector, profile for `/api/features`).
6. The flag-name generator: `api/scripts/gen-flag-names.mjs` writes `site/src/features/flags.ts` (names and descriptions only). A test fails if the committed copy differs from the generated one.
7. Consistency test (extend T-002's `routes.test.ts`): every route `flag` is declared. The "every declared flag is used" check is added by T-029, once flags are in use.
8. Tests:
   - `isEnabled` for each state (including `roles` with and without matching groups, anonymous callers);
   - the precondition;
   - the authorizer context;
   - middleware 404 before 403;
   - public-route evaluation;
   - `/api/features` lists only `everyone` flags, and doesn't vary by caller;
   - `/api/me` features;
   - a stale `FLAG#` state for an undeclared flag is ignored.

## Out of scope
The admin API (T-027), the site (T-026), and flagging existing routes (T-029).

## Acceptance criteria
- [ ] Registry, evaluation, enforcement and routes as above, with the tests in Scope 8.
- [ ] IAM additions exactly as in Scope 5.
- [ ] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test
tools/ci.sh
```

## Follow-ups
-

## Progress log
