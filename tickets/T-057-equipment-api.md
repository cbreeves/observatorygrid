---
id: T-057
title: Equipment API, table and encrypted site locations
milestone: M8 Observers and equipment
status: done
depends: [T-055, T-056]
size: L
model: opus
human_input: none
---
# T-057: Equipment API, table and encrypted site locations

## Goal
Observers can create, read, update and delete their equipment items, imaging trains and sites through `/api/equipment`, behind the `observers` flag; train summaries stay current; site locations are encrypted; account deletion erases it all.

## Background
Design: `docs/design/equipment.md` §6 (privacy, encryption, erasure) and §7 (table, routes, limits, flag). Validation and math come from `shared/equipment` (T-056); the `observer` permission and its default grant come from T-055.

## Scope
1. **Infrastructure** (`infrastructure/api.yaml`): `EquipmentTable` (as §7; data-key encryption, PITR); `EquipmentFunction` with least-privilege IAM: table access limited to `dynamodb:LeadingKeys` = its own pattern; `kms:Encrypt`/`kms:Decrypt` on the data key **only** with `kms:EncryptionContext:purpose` = `site-location`. Add the function to `UsageReadFunction`'s `FUNCTION_NAMES`. Routes as §7 behind the JWE authorizer. Add `README.md`/`deploy.py` notes as needed (rule 6).
2. **Flag:** declare `observers` in `api/src/lib/flags.ts` (`removeWith: 'T-061'`); every route `flag: 'observers'`, `auth: 'observer'`.
3. **Handlers** (`api/src/handlers/equipment.ts`): items, trains, sites and the observer profile (`PROFILE` item; `PUT /api/equipment/profile`, included in `GET /api/equipment`); validation through `shared/equipment`; limits (200 items, 50 trains, 10 sites); deleting an item or site that a train uses → 409 listing the trains; editing an item recomputes and writes every affected train's summary in the same `TransactWriteItems`; train writes store the summary.
4. **Locations:** encrypt latitude/longitude together with the data key and context `{ purpose: 'site-location', sub }` on write; decrypt only for the owner's `GET`. Never log them; error bodies never echo them. Reuse `lib/kms.ts`.
5. **Erasure:** a new eraser that deletes the user's whole `EquipmentTable` partition, in `eraseUser` (order rule: privileges first).
6. **Bootstrap:** the equipment routes' requirement `observer` (extend the bootstrap test).
7. **Tests** (failure paths per CLAUDE.md rule 3): flag off → 404; no `observer` (an admin, via the exclusion) → 403 from the code floor; another user's ids are never reachable (keys come from the principal only); validation errors; limits; 409 on in-use deletes; summary recompute on item edit; encryption context passed and ciphertext stored (stubbed KMS); a decrypt failure doesn't leak; erasure; IAM template tests for the KMS condition and `LeadingKeys` (with the `Null` pattern from T-048 where `dynamodb:Attributes` is used).

## Out of scope
- The UI (T-058).
- Deploying (rule 2): the log lists what the human runs.

## Acceptance criteria
- [x] All routes and rules in Scope 1–6 exist, with the tests in Scope 7; IAM is least-privilege.
- [x] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test
tools/ci.sh
```

## Follow-ups
- `tools/ci.sh`'s `api tests` summary is empty: its `sed` looks for TAP lines (`# pass N`), but `node --test` now prints `ℹ pass N` (the tests do run; `build/ci.log` has the counts). The step timing also reads `0 s`.
- When T-061 deploys: after the `api` stack update, re-run `authz-bootstrap` (put-if-absent) so the eleven `ROUTE#… /api/equipment…` requirements (`observer`) exist; until then the authorizer has no requirement for those routes.

## Progress log

### 2026-12-09
Done. (The earlier interrupted run had left no changes; this run did the whole ticket.)

- **Infrastructure** (`infrastructure/api.yaml`): `EquipmentTable` (pk/sk, data-key SSE, PITR 30 days, Retain, deletion protection); `EquipmentLogGroup`; `EquipmentRole`: `Query`/`PutItem`/`UpdateItem`/`DeleteItem` on `EquipmentTable` only with `ForAllValues:StringLike dynamodb:LeadingKeys ['USER#*']` (no Scan, no index, no GetItem); usage counter; data key via DynamoDB (`kms:ViaService`); `SiteLocations`: `kms:Encrypt`/`kms:Decrypt` on `DataKey` only with `kms:EncryptionContext:purpose = site-location` **and** `ForAllValues:StringEquals kms:EncryptionContextKeys [purpose, sub]` with the T-048 `Null` guard (so it can't open refresh tokens, which carry `record`). `EquipmentFunction` (`api/dist/equipment`, env `EQUIPMENT_TABLE`, `DATA_KEY_ID`, `USAGE_TABLE`), integration, invoke permission, the 11 routes with `JweAuthorizer`, `"equipment"` in `UsageReadFunction`'s `FUNCTION_NAMES`, output `EquipmentTableName`. `AuthRole` gets `ErasureEquipment` (`Query`, `DeleteItem`, `USER#*`; no KMS) and `AuthFunction` gets `EQUIPMENT_TABLE`. `DataKey` metadata names the new table. No wildcards, no widened policy.
- **Flag**: `observers` in `api/src/lib/flags.ts` (`removeWith: 'T-061'`); `site/src/features/flags.ts` regenerated (`npm --prefix api run gen:flags`). Not turned on anywhere; no site route or nav (T-058).
- **Handlers** (`api/src/handlers/equipment.ts`, added to `api/build.mjs`): `GET /api/equipment` (items, trains with summaries, sites with decrypted locations, profile, limits); `POST`/`PUT`/`DELETE /api/equipment/{items,trains,sites}/{id}`; `PUT /api/equipment/profile`. All `auth: 'observer'`, `flag: 'observers'`. Keys are built from `principal.sub` only. Validation via `shared/equipment` (400 `invalid` with `fields`: codes only); limits 200/50/10 (409 `limit`); 409 `exists` / 404 for create/edit; deleting an item or site a train uses → 409 `in_use` with `trains: [{id, name}]`; editing an item revalidates and recomputes every train using it, all in one `TransactWriteItems` (≤ 52 operations).
- **Locations** (`api/src/lib/kms.ts`: `sealSiteLocation`/`openSiteLocation`, sharing the module's KMS client): latitude and longitude encrypted together under the data key with context `{ purpose: 'site-location', sub }`; only `locationCiphertext` is stored. Decrypted only in the owner's `GET`. KMS errors are rethrown carrying only the error name; validation errors carry codes only; nothing logs a location.
- **Erasure**: new `equipment` eraser (whole `USER#<sub>` partition, idempotent) in `ERASERS` after `researcher-applications` and before `cognito-user` (privileges first, Cognito last).
- **Bootstrap** (`infrastructure/deploy.py`, `README.md`): `BOOTSTRAP_EQUIPMENT_ROUTES` → `observer`; `PERM#observer`'s fresh `uses` becomes 2 + 11.
- **Tests**: `api/test/equipment.test.ts` (26 tests, in-memory table with transactions and conditions, stub KMS that enforces key and context): flag off → 404 on all 11 routes; no `observer` (admin) → 403 from the code with no table access; no principal → 500; another user's ids unreachable and every key is the caller's partition; a ciphertext sealed for another sub doesn't open; validation errors, path/body id mismatch, bad JSON; exists/404; limits (no KMS call for a refused site); 409 `in_use` for items (any slot, incl. wheel slots) and sites; summary recompute on item edit in a single transaction (other trains untouched); 409 `breaks_trains`; train summary stored (= `computeCapabilities`); site seeing feeds the summary and a site edit recomputes its trains; encryption context and key id passed, only ciphertext stored, location never in the table or logs; decrypt failure and tampered ciphertext → listed without location, no location or ciphertext in body or logs; encrypt failure → generic 500, nothing written; profile; revision conflict → 409. `api/test/erasure.test.ts`: equipment seeded for both users, erased for the subject only, in the fixed order, with a fault/retry test. `api/test/iam-template.test.ts`: `Null` guard on every `ForAllValues` over `kms:EncryptionContextKeys`, the `SiteLocations` condition (and that no other statement uses that purpose), `LeadingKeys` on the table and no other tables. `tests/python/test_api_iam.py`: `EquipmentRole` rights, `AuthRole`'s equipment erasure rights, and the code's context matches the policy. `tests/python/test_deploy_bootstrap.py`: equipment route requirements and `api.yaml` agree. `api/test/routes.test.ts` includes the new route table.
- Mutation checks (temporarily broke the in-use check, the context, the site recompute and the item limit): each made the equipment tests fail; restored.

Verification: `npm --prefix api test`: 493 pass, 0 fail. `tools/ci.sh`: CI OK (all steps, incl. cfn-lint, iac-security 148 passed, python tests 144, licenses).

Deviations and decisions:
- **Partition revision**: the `PROFILE` item also holds `rev`; every write checks and bumps it in its transaction, so limits, references and summaries are decided against a consistent view (concurrent write → 409 `conflict`). `PROFILE` therefore exists after the first write even if the profile is empty (`GET` returns `{}`).
- **Ids**: `POST /…/{id}` uses the client-chosen id from the path (the design's route list); a different `id` in the body is 400.
- **Site edits** also recompute trains whose default site it is (sampling and limiting magnitude use its seeing and sky). The design says summaries follow "the train or any item it uses"; the site is part of that input.
- **Item edits that would invalidate a train** (kind change, fewer wheel slots, filter size) are refused with 409 `breaks_trains` and each train's field errors, instead of storing an invalid train.
- **Decrypt failure** on `GET` lists the site with `location: null, locationUnavailable: true` (200), and logs only the site id and the KMS error name.
- IAM is tighter than the ticket: `kms:EncryptionContextKeys` limited to `[purpose, sub]`. No `ConditionCheckItem` or `GetItem` (unused).
- Existing tests changed (rule 5): `api/test/flags.test.ts` and `api/test/admin.test.ts` list the declared flags, so they now include `observers` (plus assertions for its `removeWith`); the admin feature tests now pick flags by name rather than array position, with the same assertions.

For the human (with T-061, not now): deploy the `api` stack (new table, function, role, routes), then `python3 infrastructure/deploy.py authz-bootstrap --admin-email …` to add the equipment route requirements, then turn `observers` on for a role to try it. Nothing was deployed and no AWS command was run.

