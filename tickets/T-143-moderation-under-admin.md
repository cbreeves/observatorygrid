---
id: T-143
title: Move response moderation removal under /api/admin (admin and MFA floor)
milestone: M17 Follow-ups and hardening
status: todo
depends: []
size: M
model: opus
human_input: none
---
# T-143: Move response moderation removal under /api/admin (admin and MFA floor)

## Goal
Removing a response's files is an admin route, so the authorizer's admin-and-MFA floor applies, as for other moderation.

## Background
Source: T-072 #2. Decided by the human (2026-12-10). `POST /api/responses/{id}/remove` sits outside `/api/admin/`, so it needs only `requests:moderate`, without the admin floor. Read the full text of each source follow-up in that ticket's `## Follow-ups` section before starting.

## Scope
1. Move it to `POST /api/admin/responses/{id}/remove` (keeping `requests:moderate` as well); remove the old route.
2. Update the site (ResponsesPanel and the researcher/admin removal UI), the route map (authz-bootstrap must map the new route; note it for the deploy ticket T-078), `api.yaml` routes, and `docs/design/request-responses.md` §10.
3. Tests for the failure paths: no MFA, not admin, missing permission (rule 3).

## Out of scope
- Anything not listed above: put it under Follow-ups.

## Acceptance criteria
- [ ] Removal only through the admin route, with the MFA floor; failure-path tests; `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test && npm --prefix site test -- --run
tools/ci.sh
```

## Follow-ups
-

## Progress log
