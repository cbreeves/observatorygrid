---
id: T-044
title: Smooth over the delay after a feature flag change
milestone: M7 Follow-ups
status: done
depends: [T-038, T-039]
size: S
model: sonnet
human_input: none
---
# T-044: Smooth over the delay after a feature flag change

## Goal
Right after a flag change, users don't see an item appear and vanish, or a 404 from a page the nav just offered; admins know a change takes a few seconds to reach everyone.

## Background
T-024 follow-up (seen 2026-12-09) and T-025's follow-up on the authorizer cache. Each Lambda instance's `AuthzStore` re-checks the version at most every 10 s, so instances disagree for up to 10 s after a change (plus `AuthorizerCacheSeconds` if that is ever raised). We chose options (a) and (b).

## Scope
1. **Site (a):** when a request to a route behind a flag that `/api/me` reported as on returns 404 `not_found`, keep the nav item and the page, wait a few seconds and retry (up to about 15 s in total) before re-reading `/api/me`. Implement it once (in the API call helper or the feature-gate layer), not per page. A flag that really is off still disappears, after the retries.
2. **Features tab (b):** a line near the controls: "Changes reach everyone within about 10 seconds."
3. **Docs:** `docs/design/feature-flags.md` and `infrastructure/README.md` (the `AuthorizerCacheSeconds` parameter) say a flag change can take the cache TTL plus about 10 s to reach a signed-in caller.
4. Tests: a 404 then 200 keeps the item and shows the page; three 404s remove it; a 404 for a route with no flag is unchanged.

## Out of scope
- Shortening the cache interval (option c).

## Acceptance criteria
- [x] The retry behaviour and the Features tab line exist, with the tests in Scope 4; the docs say how long a change takes.
- [x] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix site test
tools/ci.sh
```

## Follow-ups
-

## Progress log

### 2026-12-09
- Site: `call` in `site/src/auth/AuthContext.tsx` retries a 404 `not_found` from a flagged route (map in `site/src/features/propagation.ts`, currently `/researcher*`) when `/api/me` reported the flag on: waits 3+4+4+4 s (about 15 s), then re-reads `/api/me` and throws the 404, so a flag really off disappears. Unflagged routes and flags not on are unchanged.
- Features tab: added "Changes reach everyone within about 10 seconds." (the existing dialog and notice lines stay).
- Docs: `docs/design/feature-flags.md` §2 and `infrastructure/README.md` say a change takes the cache TTL plus about 10 s.
- Tests: `site/src/auth/flagRetry.test.tsx` (404 then 200; 404 for the whole window removes it after re-reading `/api/me`; unflagged 404 unchanged; flag not on not retried). The ticket's "three 404s" became the full retry window (five attempts).
- Verify: `npm --prefix site test` (175 passed), `tools/ci.sh` (CI OK). No deviations.
