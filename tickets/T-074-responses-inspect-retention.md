---
id: T-074
title: Inspection on arrival and the retention sweep
milestone: M10 Request responses
status: done
depends: [T-072]
size: M
model: opus
human_input: none
---
# T-074: Inspection on arrival and the retention sweep

## Goal
Each uploaded file is inspected from byte ranges and its warnings recorded; files are deleted a year after their request closes, with a warning email 30 days before.

## Background
Design: `docs/design/request-responses.md` §6 (inspection), §2 decision 5 and §8 (retention). Readers from T-070; infrastructure from T-071.

## Scope
1. `ObservationInspectFunction`: S3 event → ranged `GetObject` (FITS blocks, XISF header ≤ 1 MB, SER and ADV headers, magic bytes of raw/AVI files, zip tail ≤ 8 MB) → T-070 readers and checks → `UpdateItem` on the file item. Idempotent on retries; tolerant of deleted objects. Never logs header values, names or keys beyond the response id.
2. Request close hook: when a request leaves `published` (closed, cancelled, expired; T-063's transitions and sweep), set `retainUntil` and `retainBucket` on its responses.
3. `ResponsesSweepFunction` (daily): warning email at −30 days (once), delete the response's objects by prefix at 0 (the Glacier IR archive once T-083 exists) and set `files-expired`, release upload reservations older than 8 days.
4. Tests with stubbed clients: each format, a corrupt file, a zip with an executable (blocks submit), location-present warning, retention dates, warning sent once, deletion paginates.

## Out of scope
- UI display of warnings (T-075, T-076).

## Acceptance criteria
- [x] Scope 1–4.
- [x] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test
tools/ci.sh
```

## Follow-ups
- A file whose inspection fails after Lambda's two async retries (an AWS error, not bad bytes) stays uninspected; for a zip that blocks submit until the observer deletes and re-uploads it. A "check again" action (or an on-failure destination that re-queues) could re-run inspection.
- The requests expiry sweep's self-healing pass reads every closed, cancelled and expired request from `by-status` daily and filters out those with `retentionSetAt` in code; fine at today's scale, but it grows with the number of ended requests. A sparse "retention pending" index or a `FilterExpression` would bound it.
- T-083: the sweep already deletes everything under the response's prefix (including `archive.tar`); when the archive replaces the originals, check that the archive task's ObjectCreated event is ignored by inspection (it is: not a file key) and that the sweep's list/delete covers its side files.
- `local-infra` has no S3 emulator (T-071 follow-up), so inspection and the sweep's deletes can't run locally yet.
- The retention warning goes to the request's owner only; telling the observer that their files will be deleted (e.g. in the observer UI) is not designed (§7 names only the researcher).

## Progress log

### 2026-12-10 — done
Started from a clean branch (the interrupted earlier run had left no changes).

**Inspection (`api/src/handlers/observation-inspect.ts`).** Replaces the T-071 placeholder. Per S3 record: parses `responses/<requestId>/<responseId>/<category>/<group>/<fileId>-<name>` (S3's URL encoding decoded; other keys such as `archive.tar`, other buckets and malformed records are `ignored`), finds the `FILE#` item (or, when the object arrives before the browser calls complete, the `UPLOAD#` reservation for that file id; neither → `orphan`, nothing read), runs `inspectFile` (T-070) through ranged `GetObject` reads capped at 16 MiB in total, computes `checkFile` warnings against the request and the response's night/site longitude, and stores `inspection`, `warnings` and `inspectedAt` with one `UpdateItem` conditional on the item still holding that `s3Key`. If the item changes under it (the upload completes) it re-locates and writes to the file. `NoSuchKey` → `gone`; other AWS errors throw so Lambda retries the event. Logs only `{ outcome, responseId }`.
- Race with completion: `POST …/uploads/{uid}/complete` (handlers/responses.ts) now carries an inspection found on the reservation into the file item, and its transaction deletes the reservation only if `inspectedAt` is unchanged since it read it; if inspection wrote meanwhile the transaction cancels, the upload is read again and the transaction retried (≤ 3 attempts). Either order ends with the result on the file.

**Close hook (`api/src/lib/response-retention.ts`, requests function).** `retainUntil` = end + 365 days, `retainBucket` = its month. Run after `close` and `cancel` (handlers/requests.ts `transition`) and after every expiry (`expireIfDue`, used by reads and the daily sweep). It sets the retention on each `RESP#` item without one (conditional, idempotent; Query projects only `pk, sk, retainUntil`), then stamps the request `retentionSetAt`. A failure is logged and never fails the close or read; the daily requests sweep (`sweepExpired`) retries every ended request without the stamp (which also covers requests ended before this deploy). A response created on an already-ended request gets its retention at creation; one created while the request closes re-reads the request after its put and sets it, so either the hook or the create sees the other.

**Sweep (`api/src/handlers/responses-sweep.ts`).** Reads `by-retention`: (1) bucket `UPLOAD` up to now: stale reservations (upload items now carry `retainBucket: UPLOAD`, `retainUntil: created + 8 days`) are aborted/deleted and released from the quota and the response; (2) months from 24 back to next month, `retainUntil ≤ now + 30 days`: each item re-read consistently; due ones expire, others are warned. Warning: one email per request to the owner (profile email) for its submitted, not-yet-warned responses; `retentionWarnedAt` is claimed conditionally first (so it is sent once), and given back if the send fails. Expiry: reservations released, every object under the response prefix deleted (`ListObjectsV2` + `DeleteObjects`, ≤ 1000 per page, covers strays and the future archive), file items deleted and their bytes released from the observer's quota (the response keeps `bytes`/`fileCount` as a record), then `status: files-expired`, `filesExpiredAt`, `REMOVE retainBucket` (conditional on status unchanged; a failure part-way is finished next run without double counting). Logs counts only.

**Infrastructure** (`infrastructure/api.yaml`, README updated, rule 6): `RequestsRole` gains `ResponsesRetentionRead` (Query, `REQ#*`, attributes `pk, sk, retainUntil`, `SPECIFIC_ATTRIBUTES`) and `ResponsesRetentionWrite` (UpdateItem of `pk, sk, retainUntil, retainBucket`), both with the Null guard; `RequestsFunction` gets `RESPONSES_TABLE`. `ObservationInspectRole` gains `dynamodb:Query` (same `REQ#*` condition) to find a reservation. `ResponsesSweepRole` gains `ProfileRead` (GetItem on `ProfileTable`, the owner's address, as T-071's follow-up anticipated); the sweep gets `PROFILE_TABLE`. Placeholder wording removed from the descriptions. `.checkov.yaml`: the CKV_AWS_116 (DLQ) reason was wrong for the asynchronously invoked functions (T-071 follow-up); corrected to say why they need none (idempotent daily runs; inspection failures leave a visible "still being checked" state). No `*`, no new bucket or key access.

**Tests.** `api/test/responses-inspect.test.ts` (12): key parsing; FITS with location and observer (stored only as present, values in neither table nor logs, only header ranges read); every format (`.fits.fz`, XISF, SER, ADV, CR2, AVI, text); corrupt FITS and a fake NEF; type mismatch; read budget; zip with an executable flagged and submit refused (409 `cannot_submit`); a safe zip refused until inspected, then submitted; object before completion (result on the reservation, carried to the file, shown by the API); completion racing inspection (mutation-checked: without the new condition the test fails); orphan, gone, ignored; idempotence and AWS errors rethrown. `api/test/responses-retention.test.ts` (14): dates (leap year), close/cancel/publish through the routes, expiry on read, a failed hook retried by the requests sweep, hook idempotence and projection, responses created on/while closing, reservation index entry; sweep: warning once per request (not drafts, removed, or already warned), failed send retried, expiry with paginated prefix deletion (stray + archive objects), quota released and record/comments kept, part-way failure finished next run, unsubmitted deleted whole, removed keeps status, stale reservations released (7-day one kept), 2500-key prefix in 1000/1000/500 batches, email content. Fakes (`responses-fakes.ts`) gained `by-retention`/`by-status` queries, `REMOVE`, ranged `GetObject`, `ListObjectsV2` (key-based continuation, as S3) and `DeleteObjects`.

Test changes with reasons (rule 5): in `responses-stubs.test.ts` the two placeholder tests asserted the T-071 stubs' behaviour ("inspection only counts records", "the sweep does nothing yet"), which this ticket replaces by design; the first became "inspection logs no object key or other event field" against the real handler (same key and assertions), the second is superseded by responses-retention.test.ts. `api/test/iam-template.test.ts` and `tests/python/test_api_iam.py` allowed `ResponsesTable` for `RequestsRole` and `ProfileTable` for `ResponsesSweepRole` only together with new exact assertions on those statements (actions, partitions, attributes, Select, Null guard), and now also pin the inspect role's actions; nothing was loosened otherwise.

**Deviations / decisions.** (1) A response never submitted (draft, licensed) whose retention ends is deleted whole (files, reservations, comments, item, quota released), since nothing was licensed and `files-expired` is not a valid transition from those states. (2) A `removed` response at its retention date keeps `removed` (final) and only leaves the index. (3) The warning is grouped per request (one email naming the number of responses) rather than one per response. (4) Stale reservations are found through `by-retention` under the bucket `UPLOAD`, since the table has no other way to find them without a Scan. (5) Inspection also stores the computed `warnings` (the API still computes them live for its views, so request edits are reflected).

**Verification.** `npm --prefix api test`: 777 tests, 777 pass. `tools/ci.sh`: CI OK (every step ok, including cfn-lint, iac-security 279 passed / 0 failed, python tests 182, licenses). No AWS was touched; deploying is T-078 (human).


### 2026-12-10 — fix after merging develop (interactive session)
The runner's merge of `develop` was textually clean but `tools/ci.sh` failed at `api typecheck`: T-073 (merged while this ticket ran) made `mailer: Mailer` required in `ResponsesDeps`, and this ticket's new tests `responses-inspect.test.ts` and `responses-retention.test.ts` build `ResponsesDeps` without it. Both now pass a stub mailer that accepts and discards sends (email isn't under test there; T-073's own tests cover it). No test assertion changed. `npm --prefix api run typecheck` OK; `npm --prefix api test`: 813 pass, 0 fail.
