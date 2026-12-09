---
id: T-012
title: Site usage beacon
milestone: M2 Usage
status: done
depends: [T-011, T-007]
size: S
model: sonnet
human_input: none
---
# T-012: Site usage beacon

## Goal
The site reports each page view to `POST /api/usage/view` without cookies, storage or identifiers, without delaying navigation, and not at all for admins or visitors who ask not to be tracked.

## Background
Design: `docs/design/usage-counting.md` §3, §4 (Site), §8 decision 1 (GPC/DNT honoured). The test runner and auth context with `has(p)` are from T-007.

## Scope
1. `site/src/usage/beacon.ts` and a hook used once in `App.tsx`. On every route change, it sends one `fetch('/api/usage/view', { method: 'POST', keepalive: true, headers: { 'x-og-request': '1', 'content-type': 'application/json' }, body })`. Fire and forget: no `await` in the navigation path, and errors are swallowed.
2. Body:
   - `page`: the matched route pattern (via `matchRoutes`), plus the slug for blog posts and guides, never `location.pathname` or the query string;
   - `entry: true` on the first view after a full page load (a module variable, not storage);
   - `referrerHost` on entry only, if `document.referrer` is another site (host name only);
   - `signedIn`: a boolean.
3. **No beacon when:** the user has `admin`; `navigator.globalPrivacyControl === true`; or `navigator.doNotTrack === '1'`.
4. **No cookies, `localStorage`, `sessionStorage` or IndexedDB are touched** (tested by spying on them).
5. Tests (Vitest):
   - one beacon per route change, with the pattern, not the path;
   - entry and referrer only on the first view;
   - a same-site referrer is omitted;
   - none for admins, with GPC, or with DNT;
   - no storage access;
   - a failed `fetch` doesn't throw;
   - every route in `App.tsx` maps to a page name that the API's allow-list (`api/src/lib/usage-pages.ts`, read from the test) accepts.

## Out of scope
Privacy Policy text (T-014).

## Acceptance criteria
- [x] Beacon behaviour as above, with the tests in Scope 5.
- [x] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix site test
tools/ci.sh
```

## Follow-ups
- `tools/check.sh --area site` fails its typecheck step (`npm --prefix site exec -- tsc -b` looks for `tsconfig.json` in the repo root); `tools/ci.sh` and `tsc -b` run inside `site/` pass.

## Progress log

- 2026-12-09: Added `site/src/usage/beacon.ts` (`sendView`, `useUsageBeacon`) and called the hook once in `App.tsx`; tests in `site/src/usage/beacon.test.tsx` (11). Earlier interrupted run had left no changes. Decisions: no beacon until auth status is known (signed-out, or signed-in with permissions loaded), so an admin's first view is never counted; redirect routes (`/blog`, `/guides/...`) send nothing and the entry flag passes to the page they lead to; unmatched paths report `other`. The allow-list test reads `api/src/lib/usage-pages.ts` as text so the site build doesn't depend on api sources. Verify: `npm --prefix site test` 18 passed; `tools/ci.sh` CI OK. Deviation: none.
