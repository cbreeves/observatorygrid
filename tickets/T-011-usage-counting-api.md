---
id: T-011
title: Usage counting API and counters
milestone: M2 Usage
status: done
depends: [T-002]
size: M
model: sonnet
human_input: none
---
# T-011: Usage counting API and counters

## Goal
The back end counts page views (sent by the site, T-012), API use and feature events as daily totals. It never stores or logs anything that identifies a person.

## Background
Design: `docs/design/usage-counting.md` §2 (the rules: count, don't track), §3 (what is counted), §4 (site, API, data). The middleware is from T-002.

## Scope
1. `infrastructure/api.yaml`:
   - `UsageTable` (`pk`/`sk`, `PAY_PER_REQUEST`, PITR, Retain, deletion protection, AWS-owned encryption since it holds no personal data, no TTL) with a metadata block saying it holds no personal data and why. Output `UsageTableName`;
   - `UsageCollectFunction` (`api/dist/usage-collect`, added to `api/build.mjs`) with log group, integration and invoke permission. Route `POST /api/usage/view` **without** the authorizer, with a tight throttle in the stage's `RouteSettings` (and added to the stage's `DependsOn`);
   - its role: `dynamodb:UpdateItem` on `UsageTable` only;
   - every function that counts through the middleware gets `dynamodb:UpdateItem` on `UsageTable`, and env `USAGE_TABLE`: auth, profile, and `AdminFunction` if T-005 is already merged (otherwise T-005 adds it).
2. `api/src/lib/usage.ts`:
   - `count(kind, ...parts)` adds to an invocation-local buffer;
   - `flush()` sends one `UpdateItem ... ADD n :n` per distinct counter, in parallel, under the key `DAY#<UTC date>` / `<kind>#<parts>`. Write errors are logged and never fail the request;
   - with no `USAGE_TABLE` (tests), counting is a no-op.
3. Middleware (T-002): after each request, `count('api', routeKey, statusClass)` and `flush()`.
4. Feature events where they happen, through `count('event', name)`: `signup.completed` (confirm), `signin.password`, `signin.<provider>`, `mfa.enabled`, `mfa.disabled`, `account.deleted`, `profile.updated`.
5. `api/src/handlers/usage-collect.ts`:
   - validates `{ page, entry?, referrerHost?, signedIn }`: the page must match the pattern allow-list in `api/src/lib/usage-pages.ts` (with a slug only for patterns marked public content, slug `^[a-z0-9-]{1,80}$`), otherwise it counts as `other`. `referrerHost` must be host-name syntax, lower-cased, at most 100 characters. Body at most 512 bytes;
   - drops known bots by User-Agent regex, then discards the User-Agent;
   - counts `view#<page>`, plus `visit#<page>` and `ref#<host>` when `entry`, plus `view-signed-in#<page>` when `signedIn`;
   - answers 204;
   - **never logs or stores the IP, User-Agent, cookies or the raw body.** The middleware's request log line has no `sub` here.
6. Tests: validation and the `other` fallback, the bot filter, counter keys, `flush` failures not failing the request, the middleware counting each request, and that nothing from the request beyond the counted fields reaches a log or a write. Capture the log output in the test.

## Out of scope
The site beacon (T-012) and reading counters (T-013).

## Acceptance criteria
- [x] Table, function, route, throttle and IAM as above; cfn-lint clean.
- [x] Counters written as in §4; the tests in Scope 6 pass.
- [x] Nothing identifying is logged or stored (tested).
- [x] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test
tools/ci.sh
```

## Follow-ups
- T-005 (if it adds `AdminFunction`): give it `dynamodb:UpdateItem` on `UsageTable` and env `USAGE_TABLE`.
- T-012: the beacon sends an optional `slug` field next to `page` (the route pattern, e.g. `/blog/:slug`); keep `api/src/lib/usage-pages.ts` in step with the site routes.

## Progress log

### 2026-12-09
- Worktree held no earlier work; implemented from scratch.
- `api/src/lib/usage.ts` (count/flush, injectable writer), `usage-pages.ts` (allow-list), `handlers/usage-collect.ts`; middleware counts `api#<route>#<class>` and flushes; feature events in auth (confirm, sign-in via `establish`, MFA on/off, account delete) and profile PATCH; `build.mjs` bundles `usage-collect`.
- `api.yaml`: `UsageTable` (AWS-owned encryption, PITR, Retain, deletion protection, metadata), collector function/role/log group/integration/permission, unauthenticated `POST /api/usage/view` with throttle (burst 20, rate 5) and Stage `DependsOn`, `UpdateItem` on `UsageTable` plus `USAGE_TABLE` for auth and profile, output `UsageTableName`.
- Decisions: the page is sent as a route pattern with an optional separate `slug` (design key `view#/blog/:slug#<slug>`); invalid slug or unknown page counts as `other`; an invalid `referrerHost` is ignored rather than rejected; bots get 204 uncounted; oversize body 413. `AdminFunction` does not exist yet (T-005 adds its own access). No deploy docs changed (no deploy step changes).
- Tests: `api/test/usage.test.ts` (validation, `other`, bot filter, keys, flush failures, middleware counting, no leakage into logs/writes); `routes.test.ts` includes the new handler.
- Verify: `npm --prefix api test` pass; `tools/ci.sh` → CI OK.
