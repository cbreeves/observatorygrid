---
id: T-027
title: Admin API: feature flags
milestone: M4 Feature flags
status: todo
depends: [T-025, T-005]
size: S
model: opus
human_input: none
---
# T-027: Admin API: feature flags

## Goal
Admins can list the declared feature flags and set each to off, on for chosen roles, or on for everyone, audited, with preconditions enforced.

## Background
Design: `docs/design/feature-flags.md` §3 (states, `everyoneRequires`) and §6 (API). The admin function and `writeWithAudit` are from T-005.

## Scope
1. Routes on `AdminFunction` with `JweAuthorizer` (the `/api/admin/*` floor requires `admin`): `GET /api/admin/features`, `PUT /api/admin/features/{name}` and `DELETE /api/admin/features/{name}`, as in §6.
2. Handlers:
   - **list:** declared flags with description, `removeWith`, state, roles, last change, and whether `everyoneRequires` passes now; plus stored states for undeclared flags, marked stale;
   - **set:**
     - only declared flags;
     - `roles` must be non-empty and every role must exist (Cognito `GetGroup`);
     - `everyone` is refused (409, with the reason) while `everyoneRequires` fails;
     - writes through `writeWithAudit`, so the version bump refreshes every cache;
   - **delete:** only for undeclared flags.
3. Tests: each route, each refusal, the audit entry, the version bump, and stale handling.

## Acceptance criteria
- [ ] Routes and rules as above, with tests.
- [ ] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test
tools/ci.sh
```

## Follow-ups
-

## Progress log
