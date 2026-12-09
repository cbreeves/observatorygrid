---
id: T-002
title: Handler middleware and route consistency check
milestone: M1 Authorization
status: todo
depends: [T-000]
size: M
model: sonnet
human_input: none
---
# T-002: Handler middleware and route consistency check

## Goal
One small in-repo wrapper that every API handler uses for routing, the caller's identity, permission checks, CSRF, body parsing, errors and a request log line, so these are written once and can't be forgotten in a new handler.

## Background
Design: `docs/design/authorization.md` §8. No Lambda layer and no new dependency: the wrapper is bundled by esbuild like the rest of `api/src/lib/`.

## Scope
1. `api/src/lib/middleware.ts`: `api(routes, options?)` returns a Lambda handler. Each route has `handle`, optional `auth` (a permission, or `'authenticated'`), optional `csrf: true` and optional `require`. Options can set a `require` for every route. Behaviour, in order:
   - route by `event.routeKey`; unknown → 404 `{ error: 'not_found' }`;
   - build `principal` (`sub`, `username`, `permissions: Set`, `has(p)`) from the authorizer context (`permissions` is space-separated; it is absent until T-003, so treat that as just `authenticated`). A route declaring `auth` that arrives without authorizer context → 500 and an error log naming the route (misconfiguration);
   - check `require`/`auth` against the principal → 403 `{ error: 'forbidden' }`;
   - `csrf: true` → `assertSameSite`;
   - parse the body once with `readJson` for methods that have one;
   - errors through `errorResult`. **Every error body keeps an `error` field**: the site relies on it to tell handler errors from authorizer rejections (`docs/design/authorization.md` §4.1);
   - one JSON log line per request: route, status, duration in ms, `sub` if any. Never the body, tokens or headers.
2. Move `api/src/handlers/profile.ts` and `api/src/handlers/auth.ts` onto it, with no change in behaviour (same routes, statuses, bodies and cookies). Auth routes declare no `auth`; those that use `assertSameSite` today declare `csrf: true`.
3. Route consistency test `api/test/routes.test.ts`: read the `RouteKey:` values in `infrastructure/api.yaml` (a regex over the file is enough; the CloudFormation tags break plain YAML parsers) and the route tables the handlers export. Every route in one must be in the other, and every route using `JweAuthorizer` must declare `auth`.
4. Tests in `api/test/middleware.test.ts` for each behaviour in Scope 1.

## Out of scope
Authorization data (T-001, T-003), usage counting (T-011), and changes to what any route does.

## Acceptance criteria
- [ ] Middleware with the behaviours above, and tests for each.
- [ ] Profile and auth handlers use it; existing tests still pass unchanged.
- [ ] The route consistency test passes, and fails if a route is added to only one side (shown in the Progress log).
- [ ] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test
tools/ci.sh
```

## Follow-ups
-

## Progress log
