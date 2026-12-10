---
id: T-072
title: Responses API: create, license, uploads, submit, researcher access, moderation, erasers, flag
milestone: M10 Request responses
status: done
depends: [T-064, T-070, T-071]
size: L
model: opus
human_input: none
---
# T-072: Responses API: create, license, uploads, submit, researcher access, moderation, erasers, flag

## Goal
Observers create responses to their commitments, accept the license, upload directly to S3 within quotas, and submit; request owners list submitted responses (no downloads: deferred to a pay-per-use design, `docs/design/frame-analysis.md` §2 decision 6); admins can remove them; account erasure handles responses; all behind the `responses` flag.

## Background
Design: `docs/design/request-responses.md` §3–§5, §8, §10; decisions in §2. Shared code from T-070, storage from T-071, commitments from T-064 (replace its `responses` count). Authorization failure paths need tests (CLAUDE.md rule 3). Tests stub S3, KMS, SES and DynamoDB clients; nothing calls AWS.

## Scope
1. Flag `responses` in `api/src/lib/flags.ts` (`removeWith: 'T-078'`); bootstrap seeds the routes.
2. Routes of §10 except comments (T-073): create (only for the caller's own active commitment), get/update/delete (before submit), license acceptance (version must equal `observationLicense.version`; records version, time, grantees snapshot from the owner's approved application), uploads (single presigned PUT ≤ 100 MB with exact `Content-Length`; multipart create/parts/list-parts/complete/abort), file delete, submit (`canSubmit` from T-070 using stored inspection results; refused while reservations are open), researcher list and `received` (sets `receivedAt`; no download or script routes), moderation remove (audited).
3. **Quotas:** reserve on upload start with a conditional update on `OBS#<sub>/QUOTA` and the response totals; settle on complete after `HeadObject` (delete and refuse oversize or over-quota objects); release on abort. Tests for concurrent reservations.
4. **Statuses** include `analyzing`, `analyzed`, `analysis-failed`, `archived` (set by T-082/T-083); submit only sets `submitted` here (T-082 adds starting the analysis).
5. **Commitment** `responses` count maintained on submit.
6. **Erasers** in `eraseUser`: observer (delete unsubmitted responses and their objects; pseudonymize `observerSub`/`observerName` on submitted ones; delete the quota item); researcher (when their requests are deleted, delete those requests' responses, files and items). Never log keys or names.
7. **Tests:** flag off → 404; non-observer, other observer, other researcher, signed-out → 403/404 on every route; upload before license refused; license version mismatch refused; mode switch deletes files; submit freezes (later uploads/deletes refused); presigned upload URLs carry the right bucket, key prefix and expiry; no route returns a download URL; quota boundaries; erasers; moderation audited.

## Out of scope
- Comments and emails (T-073), inspection and the retention sweep (T-074), UI (T-075, T-076).
- The account-deletion UI action (design §11).

## Acceptance criteria
- [x] Scope 1–7 with tests.
- [x] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test
tools/ci.sh
```

## Follow-ups
- Deleting a draft request (`DELETE /api/requests/{id}`, requests function) deletes its commitments but not responses made while it was published (it can be unpublished back to draft): their items and objects would be orphaned. Needs RequestsRole rights on ResponsesTable and the bucket, or refusing to delete a request that has responses. Erasure does handle it.
- `POST /api/responses/{id}/remove` is the design's §10 path, outside `/api/admin/`, so the authorizer's admin-and-MFA floor does not apply: it needs `requests:moderate` only. Consider `/api/admin/responses/{id}/remove` (design change).
- No cap on responses per commitment or files per response (bytes are bounded by the quotas). Consider limits.
- T-073: the comments eraser must pseudonymize comments an erased observer wrote on submitted responses (the responses eraser deletes `CMT#` items only with unsubmitted responses).
- A file object is orphaned if `DeleteObject` fails after its item was deleted, and a quota release is lost if its counter update fails after the item delete (both fail safe). The retention sweep (T-074) could delete stray objects by prefix and recompute `OBS#<sub>/QUOTA` from the file items.

## Progress log

### 2026-12-10 — done
The earlier run left no work on the branch (no diff, status `todo`); started from the T-071 placeholders. Dependencies T-064, T-070 and T-071 are `done`.

Done:
- **Flag** `responses` (`removeWith: 'T-078'`) in `api/src/lib/flags.ts`; `site/src/features/flags.ts` regenerated (`npm --prefix api run gen:flags`).
- **API** `api/src/handlers/responses.ts`: the 16 routes of §10 except comments, all behind the flag and the JWE authorizer: create (only for the caller's own commitment, committed or needs-recheck, to a published, closed or expired request; name, train summary and 1° region snapshotted from the commitment), `mine`, get (owner observer any status, with uploads and submit check; request owner once submitted; never the observer's sub, never an S3 key or URL), update (note, links, mode; a mode switch needs `confirm` when files exist, refuses while uploading, and deletes every file), delete (before submit), license (version must equal `OBSERVATION_LICENSE.version`; records version, time and grantees: the owner's display name and the institution of their latest approved application), uploads (single presigned PUT ≤ 100 MiB signed with the exact `Content-Length`, 15 min; multipart for larger files and every zip, part URLs ≤ 100 per call each signed with its exact length; list parts; complete with every part's ETag; abort), file delete, submit (`canSubmit` on the stored inspection; refused while reservations are open; sets `submitted` and increments the commitment's `responses` in one transaction), researcher list and `received` (idempotent), moderation remove (`requests:moderate`, reason ≤ 500, status `removed` and the audit entry in one transaction, then files deleted and reservations released; the record stays).
- **Quotas**: starting an upload is one transaction updating `OBS#<sub>/QUOTA` (`usedBytes ≤ 1 TiB − size`, created on first use), the response (`licensed`, same mode, `usedBytes ≤ 200 GiB − size`; zip mode: no file and no upload yet) and putting the `UPLOAD#` item. Completing reads `HeadObject`; an object larger than declared (or empty) is deleted and the reservation released; otherwise one transaction settles quota, response totals, the `FILE#` item and the reservation. Abort releases.
- **Shared deletion** `api/src/lib/response-files.ts` (keys, purge of files and reservations, whole-response delete), ordered so a retry never counts twice: S3 first, then the item (`ALL_OLD`), then counters only if this call deleted it.
- **Erasers**: one `responses` eraser in `eraseUser`, before the audit pseudonymization (shares its pseudonym): the responses to the user's requests (found by-owner, before the requests eraser) are deleted with files, comments and reservations, releasing other observers' quotas; the user's unsubmitted responses are deleted; submitted ones keep their files with `observerSub` → the pseudonym and `observerName` → "A former observer" (PartiQL UPDATE); the quota item is deleted. Nothing logs keys, names or notes. The auth function gets `RESPONSES_TABLE`, `OBSERVATIONS_BUCKET` and an S3 client.
- **Infrastructure** (`api.yaml`): `ResponsesIntegration`, 16 routes, `ResponsesInvokePermission`; `ResponsesFunction` env (`PROFILE_TABLE`, `APPLICATIONS_TABLE`, `AUTHZ_TABLE`). `ResponsesRole`: `RequestsRead` narrowed to GetItem; new `CommitmentResponsesCount` (UpdateItem on `REQ#*`, attributes `[pk, sk, responses]` only), `ProfileRead` (GetItem), `ApplicationsRead` (Query `USER#*`), `AuthzAuditEntries` (PutItem `AUDIT#*`, fixed attributes, as the requests and inbox roles). `AuthRole`: `ErasureResponses` (Query/DeleteItem on `REQ#*`/`OBS#*`), `ErasureResponsesByObserver` (the index), `ErasureResponsesRewrite` (PartiQLUpdate of `observerSub`/`observerName` on `REQ#*`), `ErasureResponseQuotas` (UpdateItem of the three counters on `OBS#*`), `ErasureObservations` (`s3:DeleteObject`, `s3:AbortMultipartUpload` on `<bucket>/responses/*`). No `*` action or resource; no object reads; no key access for erasure.
- **Bootstrap** (`deploy.py`) seeds the routes: 12 observer routes → `observer`; `GET /api/requests/{id}/responses`, `POST /api/responses/{id}/received` → `requests:create`; `GET /api/responses/{id}` → `authenticated` (decided in code); `POST /api/responses/{id}/remove` → `requests:moderate`. `infrastructure/README.md` updated in step (api.yaml row, observations storage section with the review checklist, bootstrap step 2).
- Dependencies: `@aws-sdk/client-s3` and `@aws-sdk/s3-request-presigner` (Apache-2.0) in `api/`; the client uses `requestChecksumCalculation: 'WHEN_REQUIRED'` so presigned URLs need no browser-computed checksum.

Tests (no AWS: in-memory tables, a fake bucket; presigning is real but local, with dummy credentials):
- `api/test/responses.test.ts` (29 tests): flag off → 404 on every route with nothing read; signed out → every route behind `JweAuthorizer` in `api.yaml` and the function alone serves nothing; a user without the permissions → 403 on every route; another observer, another researcher and an admin → 403/404 on every route against a licensed response (file and upload in progress) and a submitted one, with tables and bucket unchanged and nothing leaked; create rules; license version mismatch, once only, grantee snapshot; upload before license refused; presigned PUT (bucket host, `responses/<requestId>/<responseId>/` prefix, `X-Amz-Expires=900`, signed headers `content-length;host`) and part URLs (upload id, part number, exact lengths); complete, oversize refused and deleted, multipart resume and completion, abort; validation; quota boundaries (exactly 1 TiB and 200 GiB fit, one byte more refused); concurrent reservations (observer quota, response quota, zip's one file: of two, one wins, both reached their transaction); mode switch deletes files and releases quota; file and response delete; submit refusals (no files, uploads open, unsafe or uninspected zip), freeze (every later change refused, tables unchanged) and the commitment count; researcher list/get/received; no route returns a download URL or an S3 key; moderation audited in the same transaction, idempotent, record kept; logs carry no key, file name, name or note.
- `api/test/erasure.test.ts`: the responses eraser in the order test and fault-and-retry matrix, the full-erasure checks (nothing left for the sub, other users' responses and quotas right), and three new tests (pseudonymized submitted response; responses deleted before their requests, files before items; no double release).
- `api/test/iam-template.test.ts`, `tests/python/test_api_iam.py`, `tests/python/test_deploy_bootstrap.py`: the new statements and routes, exactly.

Changes to existing tests (rule 5), each with its reason:
- `responses-stubs.test.ts`: "serves no route until T-072" asserted the placeholder this ticket replaces; now it checks that an unknown route is 404.
- `erasure.test.ts` "a user who never acted as an admin or reviewer has nothing rewritten": its PartiQL check now ignores the responses eraser's own rewrite (the test is about the admin/reviewer erasers; the responses rewrite has its own tests).
- `iam-template.test.ts` "the response roles reach their tables only in their partitions": `ResponsesRole` may now reach `ProfileTable`, `ApplicationsTable` and `AuthzTable` and update one RequestsTable attribute; each is asserted exactly instead (actions, keys, attributes). The other two roles keep the old checks.
- `test_api_iam.py` exact index list gains `ResponsesTable/by-observer`; flag-name lists in `flags.test.ts` and `admin.test.ts` gain `responses`; bootstrap counts and route sets gain the responses routes.

Deviations:
- A response's API id is `<requestId>.<responseId>` (both UUIDs), so every route finds the item under `REQ#<requestId>` without an index (the design's `/api/responses/{id}` paths are kept).
- Path parameters are `{id}` (not `{rid}`) under `/api/requests/{id}/responses`, matching the existing `/api/requests/{id}/…` routes (HTTP API routes sharing a path segment must use one variable name).
- IAM beyond design §8's list for `ResponsesFunction`: profile and applications reads (license grantees, scope 2), audit entries (moderation, scope 2) and the commitment count (scope 5); all least-privilege as above.

Verification:
- `npm --prefix api test`: 747 tests, 747 pass.
- `tools/ci.sh`: CI OK (secrets clean, typecheck, api tests, bundle, site build/tests/lint, cfn-lint, python tests 181 OK, iac-security 279 passed / 0 failed, python-security clean, licenses 203 npm + 202 python OK).

Nothing deployed, no AWS used. To deploy (T-078, human): `python3 infrastructure/deploy.py api --review`, check the change set as listed in the README's observations storage section, deploy, then `python3 infrastructure/deploy.py authz-bootstrap --admin-email <admin>` so the route map holds the new routes; the flag stays off until T-078.

