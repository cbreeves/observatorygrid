---
id: T-063
title: Requests API: storage, researcher lifecycle, moderation, expiry
milestone: M9 Science requests
status: done
depends: [T-062, T-055]
size: L
model: opus
human_input: none
---
# T-063: Requests API: storage, researcher lifecycle, moderation, expiry

## Goal
Researchers create, edit, publish, close and cancel science requests; admins can unpublish; requests expire on their own; everything is behind the `requests` flag, least-privilege, audited where admin, and erased with the account.

## Background
Design: `docs/design/science-requests.md` §3.6 (lifecycle), §8 (erasure), §9 (table, indexes, permissions, flag, function). Validation from `shared/requests` (T-062). Permissions use the authorization model (T-055 adds default grants and exclusions; `requests:create` goes to role `researcher`).

## Scope
1. **Infrastructure:** `RequestsTable` with the three GSIs (§9), data-key encryption, PITR; `RequestsFunction` (least-privilege: its own table and indexes; KMS decrypt only with `kms:EncryptionContext:purpose` = `site-location`, used by T-064; read-only access to `EquipmentTable` for the caller's partition, used by T-064); a daily EventBridge schedule for the expiry sweep; add the function to `UsageReadFunction`'s `FUNCTION_NAMES`. README/deploy.py in step (rule 6).
2. **Flag** `requests` (`removeWith: 'T-068'`) in `api/src/lib/flags.ts`.
3. **Researcher routes** (`auth: 'requests:create'`, `flag: 'requests'`): `GET /api/requests/mine`, `POST /api/requests`, `GET/PUT/DELETE /api/requests/{id}` (owner only; delete only drafts), `POST /api/requests/{id}/publish|close|cancel`. Editing a published request's targets, time or requirements needs `confirm: true` and marks commitments `needs-recheck`. Limit 20 active per researcher.
4. **Moderation** (`auth: 'requests:moderate'`): `GET /api/admin/requests` (published and recent), `POST /api/admin/requests/{id}/unpublish` with a reason (audited, like other admin actions; visible to the researcher).
5. **Expiry:** on read and in the daily sweep (§9).
6. **Erasers:** deleting a researcher deletes their requests and the commitments to them; deleting an observer deletes their commitments (§8).
7. **Bootstrap:** `PERM#requests:create` granted to `researcher`, `PERM#requests:moderate` granted to `admin`, and the new routes' requirements (extend the bootstrap test; README in step).
8. **Tests:** lifecycle transitions and refusals; owner-only access (another researcher gets 404); flag off → 404; limits; `needs-recheck` marking; expiry; moderation with audit; erasers; IAM template tests (KMS condition, `LeadingKeys`, the `Null` pattern).

## Out of scope
- Search and commitments (T-064); UI (T-065–T-067).

## Acceptance criteria
- [x] Scope 1–7 exist with the tests in Scope 8.
- [x] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test
tools/ci.sh
```

## Follow-ups
- **T-064:** `GET /api/requests/{id}` is owner-only here (`requests:create`, other callers 404). The observer detail view on the same route key needs the route's `auth` widened (in code and in `BOOTSTRAP_REQUESTS_ROUTES`/README) with the owner view kept for the owner.
- **T-064:** if commitments get a count on the request's META item, the erasers (which delete commitments one by one) and `DELETE /api/requests/{id}` should keep it right.
- **Active limit:** counted from the `by-owner` index, which is eventually consistent, so two creates at the same instant could reach 21. A per-owner counter item would make it strict, if it ever matters.
- **Drafts are fully validated on every save.** If the T-065 wizard wants to save a half-finished request between steps, the API needs a partial-draft mode (or the wizard saves at the review step).
- **local-infra** does not run the EventBridge schedule (`generate.py` ignores `AWS::Events::Rule`); the sweep can be run by invoking the function with a scheduled event. Expiry on read covers local use.

## Progress log

### 2026-12-09
Done. (The earlier interrupted run had left no changes; this run did the whole ticket.)

- **Infrastructure** (`infrastructure/api.yaml`): `RequestsTable` (pk/sk; GSIs `by-status` (status, publishedAt), `by-owner` (ownerSub, updatedAt), `by-observer` (observerSub, committedAt), all `ALL` projection and sparse; data-key SSE, PITR 30 days, Retain, deletion protection); `RequestsLogGroup`; `RequestsRole`: `GetItem`/`Query`/`PutItem`/`UpdateItem`/`DeleteItem` on `RequestsTable` with `LeadingKeys ['REQ#*']` (no Scan, no batch, no PartiQL), `Query` on its three indexes only, `EquipmentRead` (`Query` on `EquipmentTable`, `USER#*`; for T-064), `AuthzAuditEntries` and `AuthzVersion` (the same attribute-limited, `Null`-guarded statements as `ResearcherRole`, for `writeWithAudit`), usage counter, data key via DynamoDB, and `SiteLocationsDecrypt`: `kms:Decrypt` only, `kms:EncryptionContext:purpose = site-location`, `ForAllValues:StringEquals kms:EncryptionContextKeys [purpose, sub]` with the `Null` guard (for T-064). `RequestsFunction` (`api/dist/requests`, 30 s for the sweep; env `REQUESTS_TABLE`, `AUTHZ_TABLE`, `USAGE_TABLE`, `EQUIPMENT_TABLE`, `DATA_KEY_ID`), integration, API invoke permission, the 10 routes on `JweAuthorizer`; `RequestsExpirySchedule` (`AWS::Events::Rule`, `cron(15 0 * * ? *)`) with `RequestsScheduleInvokePermission` (principal `events.amazonaws.com`, `SourceArn` the rule); `"requests"` in `UsageReadFunction`'s `FUNCTION_NAMES`; output `RequestsTableName`; `DataKey` metadata names the table. `AuthRole`: `ErasureRequestIndexes` (`Query` on `by-owner`, `by-observer`) and `ErasureRequests` (`Query`, `DeleteItem`, `REQ#*`); `AuthFunction` gets `REQUESTS_TABLE`. No wildcards, no widened policy, no new design-approved exception needed.
- **Flag** `requests` (`removeWith: 'T-068'`) in `api/src/lib/flags.ts`; `site/src/features/flags.ts` regenerated. No site route or nav (T-065–T-067).
- **Handler** `api/src/handlers/requests.ts` (in `api/build.mjs`), all routes `flag: 'requests'`:
  - researcher (`auth: 'requests:create'`): `GET /api/requests/mine` (by-owner, newest change first, `active` count and limit), `POST /api/requests` (validated with `validateRequest`, server id, draft, owner from the principal only), `GET`/`PUT`/`DELETE /api/requests/{id}` (owner only: anyone else, a missing id and a malformed id are all 404; delete only drafts, with any commitments under them), `POST /api/requests/{id}/publish|close|cancel` (draft → published; published → closed; draft or published → cancelled; anything else 409 `wrong_status` with the current status). Every write is conditional on status and `version` (409 `conflict`); `PUT` also accepts the client's `version`.
  - Editing a published request's `targets`, `time`, `constraints`, `location` or `requirements` without `confirm: true` → 409 `confirm_required` with `changed`; with it, `changedAt` is set and every `committed` commitment becomes `needs-recheck` (conditional, so withdrawn ones are untouched); the response says how many.
  - Limit 20 active (draft, or published and not past due) → 409 `limit`.
  - Moderation (`auth: 'requests:moderate'`, plus `require: 'admin'`, the `/api/admin` floor): `GET /api/admin/requests` (all published, plus any status published in the last 30 days, with `ownerSub`); `POST /api/admin/requests/{id}/unpublish` with `reason` (1–500 characters, no control characters) → back to draft with `moderation: { reason, at }` on the request (the researcher sees it; publishing again clears it), in one `writeWithAudit` transaction (`request.unpublish`, target `REQ#<id>`, `targetSub` the owner, before/after status and the reason). The admin's sub is only in the audit entry.
  - **Expiry**: a published request whose time has passed (`soonestStart` = ∞: every window ended, the campaign's last night over, the asap deadline reached) is marked `expired` (conditional on still being published) on every read (mine, get, any transition, the admin list) and by the daily sweep (`sweepExpired`; the handler runs it for an EventBridge `Scheduled Event` without a `routeKey`, otherwise the API). Drafts don't expire; publishing a request whose time has passed is 409 `past`.
- **Erasers** (`api/src/lib/erasure.ts`): `requests` (by-owner → each request's whole `REQ#<id>` partition, META last so a retry still finds it) and `commitments` (by-observer → each `COMMIT#<sub>`), after `equipment` and before `cognito-user`.
- **Bootstrap** (`deploy.py`, README): `PERM#requests:create` → role `researcher`, `PERM#requests:moderate` → role `admin`, the 8 researcher routes → `requests:create`; the 2 moderation routes are `/api/admin/*`, so they get `admin` (route map) as before.
- **Tests**: `api/test/requests.test.ts` (34; in-memory table with the three sparse indexes, conditions and pagination, fake audit store): route set and gates (flag off → 404 on all 10 with no table access; missing `requests:create`, `requests:moderate` or `admin` → 403; no principal → 500); create/validation/body size; owner-only (another researcher 404 on every per-request route, nothing changes); all allowed transitions and ten refused ones; delete with commitments; publish when past; stale version; draft edits free; confirm required per material field (`confirm` must be `true`), re-check marking and withdrawn untouched, text edits mark nothing; the limit (and closed/expired freeing places); expiry on read for windows, campaign (last night) and asap; the sweep (and its idempotence, and a request closed meanwhile is not expired over); scheduled-event dispatch; admin list window; unpublish reason validation, audit entry contents, researcher sees reason, re-publish clears it, failed audited write changes nothing, a concurrent change is refused. `api/test/erasure.test.ts`: request and commitment seed for three users, erased for the subject only (another researcher's request keeps its third-party commitment; the other user's commitment to the erased researcher's request goes with it), fixed order, META deleted last, a fault/retry test for each new eraser. `api/test/iam-template.test.ts` and `tests/python/test_api_iam.py`: `RequestsRole` (KMS decrypt-only with the purpose condition and the `Null` pattern, `LeadingKeys` on both tables, only its indexes, Authz only audit/version, no other tables, no wildcards), the schedule and its invoke permission, `FUNCTION_NAMES`, `AuthRole`'s request erasure rights and indexes. `tests/python/test_deploy_bootstrap.py`: the new permissions, grants, route requirements, counts, and that `BOOTSTRAP_REQUESTS_ROUTES` equals the api.yaml routes. `api/test/middleware.test.ts`: per-route body limit. `api/test/routes.test.ts` includes the new table.
- Mutation checks (temporarily removed the owner check, the re-check condition, and made the limit `>`): each made the requests tests fail; restored.

Verification: `npm --prefix api test` → 579 pass, 0 fail. `tools/ci.sh` → CI OK (all steps; cfn-lint; iac-security 165 passed, 0 failed; python tests 156; licenses 198 npm + 193 python OK).

Deviations and decisions:
- **Body size**: a full request (50 targets with notes and links, a 500-point path) exceeds the API's 8192-character body limit, so routes may now set `maxBodyBytes` (`api/src/lib/middleware.ts`, `readJson`); create and update allow 256 Ki characters. The default is unchanged.
- **Material fields** include `constraints` (altitude, darkness, Moon) and `location` (path, region) besides targets, time and requirements: they change what observers matched against.
- **Cancel** is allowed from draft as well as published (the design lists `cancelled` without saying from where).
- **Unpublished drafts keep `publishedAt`**, so the admin list shows recently unpublished requests; publishing again sets it anew (the asap period starts then).
- **Moderation routes** require `admin` in the route map (bootstrap, the `/api/admin` floor) and `requests:moderate` and `admin` in code; so `requests:moderate`'s only use is its grant to `admin`.
- **Sweep** runs in `RequestsFunction` (the ticket's "a daily EventBridge schedule") through an `AWS::Events::Rule`; `local-infra/generate.py` ignores that type (schedules don't run locally).
- Existing tests changed (rule 5): `flags.test.ts` and `admin.test.ts` list the declared flags, now with `requests` (plus its `removeWith`); the iam-template check that only one statement uses the `site-location` purpose now names exactly the two (`SiteLocations`, and `RequestsRole`'s `SiteLocationsDecrypt` that this ticket requires), with a new test that the latter is decrypt-only; `test_api_iam.py`'s AuthRole index list and table loops include `RequestsTable`. No check was loosened.

For the human (with T-068, not now): deploy the `api` stack (new table, function, role, routes, schedule; `AuthFunction` environment), then `python3 infrastructure/deploy.py authz-bootstrap --admin-email …` to add the permissions, grants and route requirements, then turn `requests` on for a role to try it. Nothing was deployed and no AWS command was run.
