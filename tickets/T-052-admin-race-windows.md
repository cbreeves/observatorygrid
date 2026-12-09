---
id: T-052
title: Close the race windows in retiring permissions and deleting roles
milestone: M7 Follow-ups
status: todo
depends: [T-050]
size: M
model: opus
human_input: none
---
# T-052: Close the race windows in retiring permissions and deleting roles

## Goal
Retiring a permission can't leave a grant behind, and deleting a role can't silently remove a member added at the same moment. Both are decided by consistent checks, not eventually consistent reads.

## Background
T-005 follow-ups; ticketing decided 2026-12-09. Both windows fail closed today, but each can leave unexpected state:
- **Retiring a permission** (`retirePermission` in `api/src/handlers/admin.ts`). Grants and route requirements already include a `ConditionCheck` that `PERM#<name>/META` exists, so nothing can be granted *after* retirement. But retirement decides "unused" from the `by-perm` GSI, which is eventually consistent, so a grant committed just before can be missed, leaving a dangling grant. The authorizer ignores grants of missing permissions, so this gives no extra access.
- **Deleting a role** (`deleteRole`). It checks Cognito for members (`hasMembers`), then deletes the grants and the group. A user added to the group in between is removed with it, with no audit entry for that user.

Depends on T-050, which reworks the same handlers (retry and rollback around Cognito).

## Scope
1. **Permissions: a consistent use count.** `PERM#<name>/META` gains `uses` (number). Every transaction that adds or removes a role grant, a direct grant or a route requirement does `ADD uses :1` / `:-1` on it, in the same transaction as the change. This replaces the plain `ConditionCheck`, since an update on a missing item fails the same way (use `attribute_exists(pk)` on the update).
   - Retiring deletes `META` with the condition `attribute_not_exists(uses) OR uses = :zero`. The GSI query stays only to *list* the uses in the 409 message.
   - Back-fill: `deploy.py authz-bootstrap` (or a new idempotent `deploy.py` step) computes `uses` for existing permissions from a consistent read of the items. Keep `deploy.py` and `infrastructure/README.md` in step (rule 6). Extend T-041's bootstrap test if it exists.
2. **Roles: a deletion marker and a double check.**
   - Deleting writes `ROLE#<role>/META.deleting = <time>` (conditional: not already deleting), re-checks members in Cognito, then deletes grants and group as today, then the marker. If members are found after the marker is set, clear the marker and return 409 `has_members`.
   - Adding a user to a role reads the marker with a strongly consistent `GetItem` before the Cognito add (409 `role_deleting` if set), and **again after** it. If the role became `deleting` in between, it undoes its own add (T-050's rollback path) and returns 409 `role_deleting`. Together these make sure an added member is either reported to the deleter (`has_members`) or refused, never silently dropped.
   - A marker older than a few minutes (a crashed deletion) is treated as stale: the next delete may take it over, and adds proceed. Record the timeout in the design doc.
3. **Tests** (failure paths, CLAUDE.md rule 3):
   - a grant committed while the GSI still shows no uses blocks retirement (409);
   - uses go up and down with grants, direct grants and route requirements;
   - retiring after the last use is removed works;
   - a member added during deletion: before the marker, deletion reports `has_members`; after it, the add is refused or undone;
   - a stale marker is taken over.
4. **Design doc:** `docs/design/authorization.md` §5 (the `uses` attribute, the `deleting` marker) and a short note in the rules section.

## Out of scope
- Other races listed as accepted in the 2026-12-09 triage (two admins removing each other, erasure index lag).
- Deploying (rule 2): the log lists the deploy and back-fill steps the human must run.

## Acceptance criteria
- [ ] Retirement is decided by `uses`, kept in the same transactions as every grant and route requirement change (tests).
- [ ] A member added during role deletion is never silently removed (tests for both orders).
- [ ] Back-fill exists for existing permissions; docs and README updated.
- [ ] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test
tools/ci.sh
```

## Follow-ups
-

## Progress log
