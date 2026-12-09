---
id: T-057
title: Equipment API, table and encrypted site locations
milestone: M8 Observers and equipment
status: todo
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
- [ ] All routes and rules in Scope 1–6 exist, with the tests in Scope 7; IAM is least-privilege.
- [ ] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test
tools/ci.sh
```

## Follow-ups
-

## Progress log
