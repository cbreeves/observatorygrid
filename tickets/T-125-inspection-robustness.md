---
id: T-125
title: Inspection robustness: Glacier copy events, a re-inspect action, zips with prepended data
milestone: M17 Follow-ups and hardening
status: done
depends: []
size: M
model: opus
human_input: none
---
# T-125: Inspection robustness: Glacier copy events, a re-inspect action, zips with prepended data

## Goal
Inspection ignores the archive's own copies, failed inspections can be retried, and self-extracting zips are read correctly.

## Background
Sources: T-083 #1, T-074 #1, T-070 #1. Read the full text of each source follow-up in that ticket's `## Follow-ups` section before starting.
- The archive's in-place copy to Glacier IR fires `ObjectCreated` events that re-trigger zip inspection (`api/src/handlers/observation-inspect.ts` has no event-name or status filter).
- A file whose inspection fails after Lambda's two retries (an AWS error, not bad bytes) stays uninspected and, for a zip, blocks submit.
- `shared/responses/zip.ts` reports zips with prepended data (self-extracting archives) as corrupt ("directory lies outside the file").

## Scope
1. Inspection ignores `ObjectCreated:Copy` events and objects of responses already `archived` (or otherwise past inspection); tests for both.
2. A "Check again" action for the observer on a file whose inspection failed: an API route that re-invokes inspection for that file (rate-limited, owner only), and a button in the response UI. Tests, including the authorization failure paths.
3. Zip reader: re-base offsets when the central directory sits after prepended data (compute the shift from the end-of-central-directory record), with a test zip built in the test.
4. Update `docs/design/request-responses.md` §6.

## Out of scope
- Anything not listed above: put it under Follow-ups.

## Acceptance criteria
- [x] Archive copies don't re-trigger inspection.
- [x] A failed inspection can be retried from the UI.
- [x] Self-extracting zips are read.
- [x] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test && npm --prefix site test -- --run
tools/ci.sh
```

## Follow-ups
- "Check again" is offered before submit only (when a failed zip blocks submitting). A file of a submitted response whose inspection failed stays uninspected (its warnings are missing for both parties); an observer or admin action for submitted responses could be added if that happens in practice.
- The new route `POST /api/responses/{id}/files/{fid}/inspect` reaches production with the next `deploy.py api` and bootstrap run (the route-permission map in `deploy.py` names it `observer`); that is the human's deployment, as usual.

## Progress log

### 2026-12-10
- The earlier run had left no work on the branch (clean tree, empty log), so this run started from the ticket.
- **Copy events and responses past inspection** (scope 1): the inspection core moved from `api/src/handlers/observation-inspect.ts` to `api/src/lib/inspection.ts` (the handler keeps its wiring and re-exports the core, so its imports are unchanged). Records whose `eventName` is `ObjectCreated:Copy` are ignored (outcome `copy`) before anything is read. The response is now read first, and one that is `archived`, `removed` or `files-expired` ends with `past-inspection` (no S3 read). The same item then feeds the warnings, so it is read once instead of twice. Tests: copy events (with and without the `s3:` prefix) are ignored while Put/CompleteMultipartUpload are inspected; the three past statuses are skipped and every earlier status is still inspected.
- **Check again** (scope 2): the shared rule `canRecheck` in `shared/responses/checks.ts` allows it when no inspection is stored 10 minutes after the upload, or when the file couldn't be read. The new observer route `POST /api/responses/{id}/files/{fid}/inspect` (`recheckFile` in `handlers/responses.ts`) is owner only (another observer's response answers 404) and allowed before submit only (409 `frozen` after). It returns 409 `not_failed` unless `canRecheck` holds. The rate limit is per file, at most one call a minute and 10 in all. It is claimed by a conditional UpdateItem (`recheckedAt`, `rechecks`) before anything is read, and refusals answer 429 `rate_limited`. The call runs `inspectObject` in ResponsesFunction rather than invoking ObservationInspectFunction: ResponsesRole already has `s3:GetObject` on `responses/*`, KMS Decrypt via S3, Get/Query/UpdateItem on `REQ#*` and the RequestsTable GetItem. **No IAM change** was needed, and no Lambda invoke permission was added. An AWS error answers 503 `inspection_failed`, and the attempt counts. Logs hold the response id and the outcome only. Also added: the route in `infrastructure/api.yaml` (`ResponsesFileInspectRoute`, JWE authorizer), `deploy.py`'s observer route list with `infrastructure/README.md` (rule 6), and `tests/python/test_deploy_bootstrap.py`. Site: the observer's file rows (`Uploaders.tsx`) show "Check didn’t finish" or "Couldn’t be read" with a **Check again** button. `Warnings` (`Review.tsx`) counts the files that couldn't be checked apart from those still being checked, and points to the button only before submit. Tests (API): the never-finished zip is rechecked and submit is then allowed; a stored `corrupt` self-extracting zip is read on recheck; the rate limit covers the minute, the 10-call cap, the 503 that counts and no read when refused. Failure paths: another observer gets 404; the request owner and a plain user get 403; signed out is refused; flag off gives 404; unknown or malformed file and response ids give 404; a submitted response gives 409 `frozen`; nothing changes on any refusal. The route-wide tests in `responses.test.ts` (flag off, signed out, plain user, others) now include the route. Site tests: the button appears and the result replaces the row; it is absent for files that were read or are still being checked; the rate-limit message is shown. A unit test covers `canRecheck`.
- **Self-extracting zips** (scope 3): `shared/responses/zip.ts` first tries the declared directory offset. When no directory signature lies there, it looks where the directory must end (right before the Zip64 record, or the end record) and shifts by the difference. For Zip64, the record is also looked for right before its locator when the locator's offset misses it. A damaged directory is still `corrupt`. Tests build the zips in the test (a stub plus a classic zip, one with a comment, and Zip64). They also cover a 9 MB stub larger than the 8 MB tail, an executable flagged inside a self-extracting zip, and a damaged one that is still corrupt.
- **Design** (scope 4): `docs/design/request-responses.md` §6 covers the ignored copy events and statuses, the re-basing and Check again; the §10 route table gains the new route.
- Test helper: `api/test/responses-fakes.ts`'s condition evaluator gained `<` (alongside `<=`) for the rate-limit condition; no check was loosened.
- Verify: `npm --prefix api test` → 879 pass, 0 fail; `npm --prefix site test -- --run` → 51 files, 518 tests pass; `tools/ci.sh` → CI OK.

