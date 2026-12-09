---
id: T-055
title: Role exclusions and default grants
milestone: M8 Observers and equipment
status: todo
depends: []
size: L
model: opus
human_input: none
---
# T-055: Role exclusions and default grants

## Goal
Permissions can be granted to everyone signed in (default grants) and excluded by a role (exclusions beat every grant). Bootstrap makes every signed-in user an observer, and admins neither observers nor researchers.

## Background
Design: `docs/design/equipment.md` §2, and `docs/design/authorization.md` (the model this extends; §3, §5, the safety rules, §9). Builds on T-052's `uses` counter and T-050's audit-or-rollback.

## Scope
1. **Model** (`api/src/lib/authz.ts`): load `DEFAULTS/PERM#*` and `ROLE#*/EXCL#*` into the snapshot; `effectivePermissions` = ({authenticated} ∪ defaults ∪ direct ∪ grants(roles)) − exclusions(roles). Expose why a permission is held or excluded (source and role) for the Users tab.
2. **Safety rules:** `admin` and `authenticated` can't be default-granted or excluded; a role can't grant and exclude the same permission; defaults and exclusions count in `uses` (retiring refuses while they exist); all changes are audited with the version bump.
3. **Admin API:** `PUT /api/admin/defaults` (the default grant set) and `PUT /api/admin/roles/{role}/exclusions`; `GET /api/admin/roles` includes each role's exclusions and an `everyone` entry with the defaults; `GET /api/admin/users/{sub}` marks excluded permissions with the excluding role. Bootstrap maps the new routes to `admin` (every `/api/admin/*` route is mapped automatically; check).
4. **Review API:** approving an application whose applicant is in a role that excludes `researcher` → 409 `excluded` with the reason; the Researchers tab shows it.
5. **Admin UI:** Roles tab: an **Everyone (signed in)** entry (default grants as a `FieldGroup` with its own review action) and an **Excludes** `FieldGroup` per role; confirmations list who gains or loses what. Users tab: excluded permissions struck through with "excluded by <role>"; role-change confirmations include "will lose <perm> (excluded by <role>)". Use the `site/src/ui` primitives (`docs/design/ui.md`).
6. **Bootstrap** (`deploy.py authz-bootstrap`, idempotent): `PERM#observer` ("Observer: records equipment and can be matched to requests"), `DEFAULTS/PERM#observer`, `ROLE#admin/EXCL#observer`, `ROLE#admin/EXCL#researcher`, with `uses` kept right. Extend `tests/python/test_deploy_bootstrap.py`. Keep `infrastructure/README.md` in step (rule 6).
7. **Tests** (authorization changes need failure paths, CLAUDE.md rule 3): defaults apply to everyone; an exclusion beats a role grant, a default and a direct grant; reserved names refused; grant+exclude conflict refused; `uses` with defaults and exclusions; snapshot reload after a change; the authorizer and `/api/me` agree; review approval refused for an excluded applicant; the UI shows exclusions.
8. **Docs:** `authorization.md` (model, data table, rules, admin API) per `equipment.md` §2.

## Out of scope
- The equipment feature itself (T-056–T-058).

## Acceptance criteria
- [ ] Defaults and exclusions work end to end (authorizer, `/api/me`, admin API and UI, review API) with the tests in Scope 7.
- [ ] Bootstrap seeds Scope 6, tested; docs updated.
- [ ] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test
npm --prefix site test
tools/ci.sh
```

## Follow-ups
-

## Progress log
