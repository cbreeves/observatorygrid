---
id: T-025
title: Feature flags: registry and server enforcement
milestone: M4 Feature flags
status: done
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
- [x] Registry, evaluation, enforcement and routes as above, with the tests in Scope 8.
- [x] IAM additions exactly as in Scope 5.
- [x] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test
tools/ci.sh
```

## Follow-ups
- Site: `site/src/auth/api.ts`'s `Me` type does not yet include `features` (T-026 uses it).
- The authorizer's result cache (`AuthorizerCacheSeconds`) also caches `features`, so a flag change can take up to that TTL (plus the ~10 s config check) to reach a signed-in caller's API calls; worth a line in the operator docs when T-027/T-028 document the Features tab.

## Progress log

### 2026-12-09
- The earlier run had left no changes (clean tree), so the work was done from scratch.
- `api/src/lib/flags.ts`: `FLAGS` registry (`usage-counting` → T-016; `researchers` → T-024 with `everyoneRequires: 'researcherNoticeInEffect'`), `FLAG_NAMES`, `isDeclaredFlag`, `parseFlagState` (malformed → off), `isEnabled(flag, caller, states)` (the states argument is added because they come from the cache; undeclared names are never enabled), `enabledFlags`, `PRECONDITIONS.researcherNoticeInEffect` (env `RESEARCHER_NOTICE_VERSION`; true unless it ends in `-draft`; also false when unset, failing closed) and `everyonePreconditionPasses` for T-027. No I/O, so the generator can import it.
- `lib/authz.ts`: the snapshot now carries `flags`, loaded in the same versioned refresh (no separate polling) by one consistent `GetItem` per declared flag (option `flagNames`); the `by-perm` GSI does not project `state`, and reading by key means stale undeclared states are never read. Option `load: 'flags'` reads only `CONFIG/VERSION` and `FLAG#` items, for public functions. New `lib/flag-states.ts`: lazily created flags-only store for public routes.
- Authorizer: context gains `features` (enabled flags, space-separated) and `groups`.
- Middleware: route option `flag`; off → 404 `{ error: 'not_found' }` before the permission (and CSRF) check; authorizer routes read `features` from the context, public routes evaluate as anonymous through `options.flags` (default: the cached reader). `Principal` gains `features` and `groups`.
- Routes: `GET /api/features` (public, profile function, `cache-control: public, max-age=30`, no cookies; `no-store` and an empty list if no states could be loaded); `GET /api/me` returns `features`. `api.yaml`: `FeaturesRoute` with no authorizer and the default throttle; `AUTHZ_TABLE` added to ProfileFunction and UsageCollectFunction.
- IAM (Scope 5): `ReadFeatureFlags` on ProfileRole and UsageCollectRole: `dynamodb:GetItem` on `AuthzTable` only, with `dynamodb:LeadingKeys` limited to `CONFIG` and `FLAG#*`. **Deviation:** `Query` was not granted, because the cache's flag reads are all `GetItem` (narrower than the ticket's "GetItem/Query"). UsageCollectRole also gets `kms:Decrypt`/`kms:DescribeKey` on `DataKey` via DynamoDB only, needed to read the KMS-encrypted table (ProfileRole already had it). The usage collector's route is not flagged yet (T-029); the middleware's default reader means T-029 only adds `flag:`.
- Generator: `api/scripts/gen-flag-names.mjs` (`npm --prefix api run gen:flags`, `--check`) writes `site/src/features/flags.ts` (`FLAG_NAMES`, `FlagName`, `FLAG_DESCRIPTIONS`); `api/test/flags.test.ts` fails if the committed copy differs.
- Tests: new `flags.test.ts` (each state, roles with/without matching groups, anonymous, undeclared/stale states, parsing, the precondition, cache loading and reload on version bump, flags-only load, generated copy); `middleware.test.ts` (404 before 403 and before CSRF, public evaluation, fail closed, principal fields); `authorizer.test.ts` (context `features`/`groups`; the existing context test's expected value now includes the two new fields); `me.test.ts` (`features` in `/api/me`, the existing expectations extended with `features: []`; `/api/features` lists only `everyone` flags, does not vary by caller, no cookies, cache headers); `routes.test.ts` (every route `flag` is declared; `/api/features` public). No test was removed or loosened.
- Verify: `npm --prefix api test` → 274 pass, 0 fail; `tools/check.sh --all` → OK; `tools/ci.sh` → CI OK (cfn-lint clean).
- Nothing deployed; deploying is the human's (T-009).

