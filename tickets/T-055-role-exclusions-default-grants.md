---
id: T-055
title: Role exclusions and default grants
milestone: M8 Observers and equipment
status: done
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
- [x] Defaults and exclusions work end to end (authorizer, `/api/me`, admin API and UI, review API) with the tests in Scope 7.
- [x] Bootstrap seeds Scope 6, tested; docs updated.
- [x] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test
npm --prefix site test
tools/ci.sh
```

## Follow-ups
- `docs/design/researcher-applications.md` doesn't mention the new 409 `excluded` on approval yet (only `authorization.md` was in scope).
- Deploying this needs the human: `api` deploy (new admin routes, the researcher function's `GetItem` on `ROLE#*`), then `authz-bootstrap` to seed `observer`, its default grant and the admin exclusions (T-061 or an earlier deploy ticket). After the bootstrap, admins lose `observer` and `researcher` while they are admins, as designed.

## Progress log

### 2026-12-09
Done.
- **Model** (`api/src/lib/authz.ts`): `effectivePermissions(direct, groups, roleGrants, { defaults, exclusions })` = ({authenticated} ∪ defaults ∪ direct ∪ role grants) − exclusions of the caller's roles; `explainPermissions` returns each permission's sources (implicit, default, direct, role) and `excludedBy`. Reserved names are ignored as defaults/exclusions at evaluation too. The snapshot loads `DEFAULTS/PERM#*` (one consistent query) and `ROLE#*/EXCL#*` (by-perm, per permission); the authorizer passes them, so `/api/me` (authorizer context) agrees. New `checkPermissionName` uses `default` and `exclude` refuse `admin`/`authenticated`.
- **Admin API**: `PUT /api/admin/defaults`, `PUT /api/admin/roles/{role}/exclusions` (routes added to `api.yaml`; bootstrap maps every `/api/admin/*` route from `api.yaml`, checked by `test_issues_the_expected_commands`). Grant+exclude conflict refused both ways (409 `grant_exclude_conflict`), with a ConditionCheck in each transaction against the race. Defaults and exclusions move `uses`; retiring lists them (`uses.everyone`, `uses.excludedBy`). Role deletion removes and counts down exclusions. `GET roles` has `exclusions` per role and `everyone.permissions`; `GET users/{sub}` has `permissions` (sources, `excludedBy`). All writes audited (`defaults.set`, `role.exclusions.set`) with the version bump.
- **Review API**: approval of an applicant in a role excluding `researcher` → 409 `excluded` (with `excludedBy`), before any Cognito change; detail `account.researcherExcludedBy`.
- **UI**: Roles tab Everyone (signed in) entry with its own review action, Excludes `FieldGroup` (CheckList) per role, grant/exclusion locks each way; Users tab strikes excluded permissions through ("excluded by <role>") and role-change confirmations name "will lose X (excluded by R)" / "will hold X again"; Researchers tab shows the exclusion and disables Approve with the reason; Permissions tab lists the new uses.
- **Bootstrap** (`deploy.py`): `PERM#observer`, `DEFAULTS/PERM#observer`, `ROLE#admin/EXCL#observer`, `ROLE#admin/EXCL#researcher`; `permission_uses` and the `authz-uses` scan count defaults and exclusions. README updated (rule 6). `local-infra/seed.py` reuses the items.
- **Docs**: `docs/design/authorization.md` (model, data table, safety rules, admin API, UI, bootstrap, erasure).

Deviations / decisions:
- `DEFAULTS` items carry `grantedAt` only, no `grantedBy`: account erasure only rewrites actors in `PERM#/ROLE#/USER#/ROUTE#/FLAG#` partitions, so storing a sub there would leave it unerasable; the audit entry records who. `EXCL#` items use `createdAt`/`createdBy` in the `ROLE#` partition, which erasure already covers.
- The researcher function's role gains `dynamodb:GetItem` on `AuthzTable` limited to `LeadingKeys ROLE#*` (read-only, least privilege), to read `ROLE#<group>/EXCL#researcher`; new test `ResearcherRoleAuthzRights` in `tests/python/test_api_iam.py` checks it reads only that and writes nothing in `ROLE#`.
- Existing tests whose exact-response assertions changed were extended with the new fields (admin usage/uses/roles/user detail, review account facts, admin route count 21 → 23); one site test now scopes its checkbox query to the "Permissions of observer" group because the Excludes list offers the same permission. No test was removed or loosened.

Verification: `npm --prefix api test` (432 pass), `npm --prefix site test` (154 pass), `tools/ci.sh` → CI OK (api typecheck/tests/bundle, site build/tests/lint, cfn-lint, 103 python tests).

