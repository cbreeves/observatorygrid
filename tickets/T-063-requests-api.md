---
id: T-063
title: Requests API: storage, researcher lifecycle, moderation, expiry
milestone: M9 Science requests
status: todo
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
- [ ] Scope 1–7 exist with the tests in Scope 8.
- [ ] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test
tools/ci.sh
```

## Follow-ups
-

## Progress log
