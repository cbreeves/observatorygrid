---
id: T-052
title: Close the race windows in retiring permissions and deleting roles
milestone: M7 Follow-ups
status: done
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
- [x] Retirement is decided by `uses`, kept in the same transactions as every grant and route requirement change (tests).
- [x] A member added during role deletion is never silently removed (tests for both orders).
- [x] Back-fill exists for existing permissions; docs and README updated.
- [x] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test
tools/ci.sh
```

## Follow-ups
- Account erasure (`api/src/lib/erasure.ts`, `authzUser`) deletes a user's direct grants without counting them down: its role may not update `PERM#` items, and letting it would widen its IAM. Over-counting only blocks retirement until `deploy.py authz-uses` runs again. A ticket could give erasure a narrow, attribute-limited way to decrement `uses` (design + IAM review), or have the admin API offer a recount.
- Researcher approval (`api/src/lib/researcher-review.ts`) adds applicants to `researcher` without reading the role's deletion marker; its function has no read on `ROLE#*`. Low risk (deleting `researcher` is unusual), but the same window exists there.
- `PUT /api/admin/roles/{role}/permissions` does not check the deletion marker, so grants added while the role is being deleted can outlive the group (as before T-052). A `ConditionCheck` on the marker in that transaction would close it.
- Transactions now carry one count update per changed permission: deleting a role with more than 48 grants, or a role/user change touching more than ~49 permissions, is refused with 400 `too_many_changes` (previously ~98). The admin must remove grants in smaller steps first.

## Progress log

### 2026-12-09 — done
- **Use counts.** `PERM#<name>/META.uses`: every role grant, direct grant and route requirement change in `api/src/handlers/admin.ts` moves it with `ADD #uses :±1` (conditional `attribute_exists(pk)`, replacing `existenceChecks`'s `ConditionCheck`) in the same transaction. To count each use exactly once, grant puts are now conditional on `attribute_not_exists(pk)`, grant deletes on `attribute_exists(pk)`, and a route requirement change on the stored set being what was read. Removing a use of a permission whose item is already gone moves no count. New permissions start at `uses: 0`. Retirement is decided by `uses` (delete conditional on `attribute_not_exists(#uses) OR #uses = :zero`; a lost race re-reads and answers 409 `in_use` with `count`); the by-perm query only lists uses. Items without `uses` (pre-back-fill) fall back to the index.
- **Role deletion marker.** `deleteRole` checks members, sets `ROLE#<role>/META.deleting` (conditional: none or stale), re-checks members (409 `has_members`, marker cleared), deletes grants + uncounts them with the audit entry (plus a `ConditionCheck` that the marker is still its own), deletes the group, clears the marker (also on failure, so a retry is not blocked). `setUserRoles` reads the marker (consistent `GetItem`) before the Cognito changes and again after; if a role it added is now being deleted it undoes the whole change (T-050's undo steps) and returns 409 `role_deleting` (500 `partially_applied` if the undo fails). Stale after 5 minutes (`ROLE_DELETING_STALE_MS`).
- **Back-fill.** `deploy.py authz-uses` (new, idempotent): consistent scans of permissions, then grants/requirements, then a conditional `update-item` per wrong count, recounting if one moved meanwhile. `authz-bootstrap` runs it at the end, and its items (and the local seed's, `local-infra/seed.py`) carry their counts for a fresh table (`with_uses`). `infrastructure/README.md` documents both (rule 6); `docs/design/authorization.md` §3 rules and §5 describe `uses`, the marker and the 5-minute timeout. The `AdminRole` comment in `api.yaml` was updated; no IAM change (the admin role already had `UpdateItem`/`DeleteItem`/`ConditionCheckItem` on the table).
- **Tests.** `api/test/admin.test.ts`: the fake table gained a general condition evaluator and single-item Update/Delete. New tests: a grant hidden from the index still blocks retirement; a grant committed after the check cancels it (409 `in_use`); counts go up and down with role grants, direct grants and route requirements, and retiring after the last use works; a duplicate concurrent grant is counted once; a changed requirement cancels; removing a dangling grant creates nothing; un-back-filled fallback; a member added before the marker → `has_members`; marker present → add refused; marker set during the add → add undone; undo failure → `partially_applied` (no personal data logged); stale marker taken over and adds proceed; a fresh marker blocks a second deletion; a marker taken over mid-deletion cancels it. Fixture permissions now carry back-filled `uses`, and tests that put grants directly use a `putGrant` helper that counts them. `tests/python/test_deploy_bootstrap.py`: `permission_uses`, fresh bootstrap counts, `authz-uses` commands and conditions, recount on conflict, giving up, no-op, dry-run/review, bootstrap ends with the back-fill.
- **Changed test (not weakened):** `tests/python/test_local_seed.py` compared the seed's bootstrap items with `deploy.py`'s byte for byte; the seed's `PERM#researchers:review` now correctly counts its extra `reviewer` grant, so the comparison ignores `uses` and a new assertion checks the counts exactly (the bootstrap's plus that grant).
- **Verify:** `npm --prefix api test` → 388 pass, 0 fail. `tools/ci.sh` → CI OK (Python: 99 tests OK).
- **Not verified:** DynamoDB's `=` on a string set in a condition (route requirement changes) and the CLI scans were exercised only against the fakes, not DynamoDB (Local or AWS).
- **For the human (rule 2), in one sitting:** `python3 infrastructure/deploy.py api`, then `python3 infrastructure/deploy.py authz-uses` (preview with `--dry-run`). Until the back-fill runs, permissions without `uses` are retired as before (by the index), and changes made in between leave counts off by those changes; `authz-uses` corrects them, and is safe to re-run at any time.

