---
id: T-124
title: Responses API hardening: missing-object 403, deleting requests with responses, caps, quota recompute
milestone: M17 Follow-ups and hardening
status: done
depends: []
size: M
model: opus
human_input: none
---
# T-124: Responses API hardening: missing-object 403, deleting requests with responses, caps, quota recompute

## Goal
Fix four gaps in the responses API that fail safe today but give wrong answers or leave debris.

## Background
Sources: T-071 #2 (the `s3:ListBucket` part), T-072 #1, T-072 #3, T-072 #5 (the quota part). Read the full text of each source follow-up in that ticket's `## Follow-ups` section before starting.
- `ResponsesRole` can read objects but has no `s3:ListBucket`, so `HeadObject` on a missing object answers 403, and `sizeOnS3` (`api/src/handlers/responses.ts`) turns it into a 500 instead of a 409 `upload_incomplete`.
- Deleting a draft request (`DELETE /api/requests/{id}`) deletes commitments but not responses made while it was published; their items and objects would be orphaned.
- There is no cap on responses per commitment or files per response.
- A lost quota release (counter update failing after an item delete) is never repaired.

## Scope
1. Grant `s3:ListBucket` on the observations bucket to `ResponsesRole`, with an `s3:prefix` condition limited to `responses/*` (least privilege, rule 3; comment why), and map a missing object to 409 `upload_incomplete`. Test the failure path.
2. Deleting a request that has responses: refuse it with a clear 409 (simplest, and keeps RequestsRole out of the responses data) unless the design documents say otherwise; update the site to show the reason.
3. Caps: add limits for responses per commitment and files per response in `shared/responses/model.ts` (propose values in the ticket log, e.g. 20 responses and 10,000 files), enforced by the API with tests and shown in the UI.
4. The retention sweep (or a small repair step) recomputes `OBS#<sub>/QUOTA` from the observer's file items and corrects drift; tests with a deliberately wrong counter.
5. Update `docs/design/request-responses.md` and the deploy docs if IAM changes (rule 6).

## Out of scope
- Anything not listed above: put it under Follow-ups.

## Acceptance criteria
- [x] A missing upload gives 409, not 500.
- [x] A request with responses can't be deleted into orphans.
- [x] Caps enforced and tested.
- [x] Quota drift is repaired.
- [x] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test
tools/ci.sh
```

## Follow-ups
- The response item's own counters (`usedBytes`, `bytes`, `fileCount`, `uploads`) can drift the same way as the quota (a release lost after its item was deleted); only `OBS#<sub>/QUOTA` is recomputed. A stale `uploads` count blocks submit (`uploads = :zero`). Consider recomputing unsubmitted responses' counters in the same weekly check.
- T-072 #5's other half: a file object orphaned when `DeleteObject` fails after its item was deleted is only removed when the response expires (prefix delete). A sweep step could compare a response's objects with its file items.
- T-078 (deploy check): confirm against real S3 that `HeadObject` on a missing key under `responses/` answers 403 or 404 with the prefix-limited `ObservationList`, and that `POST …/complete` before the upload answers 409 `upload_incomplete` either way.
- The organized-frames uploader could refuse files past the 10,000-file cap before starting them (Uppy `restrictions.maxNumberOfFiles` from `fileCount + uploads`), instead of relying on the API's 409 per file.

## Progress log
- 2026-12-10 (headless, opus): No earlier work on the branch; started from `develop`'s tip. Read the T-071 and T-072 follow-ups, `docs/design/request-responses.md`.
  - **Missing object (scope 1):** `ResponsesRole` gains `ObservationList` (`s3:ListBucket` on the bucket, `StringLike s3:prefix: ['responses/*']`, commented). Because S3's 404-vs-403 decision for `HeadObject` may not count a prefix-conditioned ListBucket grant, `sizeOnS3` (`api/src/handlers/responses.ts`) treats 404 as missing and confirms a 403 by listing exactly that key (`ListObjectsV2`, `Prefix` = key, `MaxKeys` 1, inside the granted prefix): not listed → missing → 409 `upload_incomplete`; listed → a real permission problem, rethrown (500). Tests: the fake S3 can answer 403 for missing keys (`missingIsForbidden`) or for a present key (`headForbidden`).
  - **Deleting a request with responses (scope 2):** `DELETE /api/requests/{id}` checks `REQ#<id>` for a `RESP#` item (keys only, `Limit 1`, `Select SPECIFIC_ATTRIBUTES`: within RequestsRole's existing `ResponsesRetentionRead`, so no IAM change) and refuses with 409 `has_responses` ("…Cancel it instead…"); nothing is deleted. The design documents don't say otherwise. The site already shows an action's refusal message on My requests; a test now covers this one.
  - **Caps (scope 3), proposed values:** `MAX_RESPONSES_PER_COMMITMENT = 20` (one per night is the intended use; deleting an unsubmitted response frees a place) and `MAX_FILES_PER_RESPONSE = 10_000` (completed and in progress together; a long night of short exposures fits, bigger sets go in a zip), in `shared/responses/model.ts`. Create counts the observer's `RESP#` items in the request's partition (consistent `Select COUNT` Query with a filter) before and after its Put, and deletes its own item if concurrent creates passed the cap (both may go; never more than 20 stay). Upload start refuses at `fileCount + uploads >= cap` (409 `too_many_files`); the reservation transaction conditions `fileCount < cap AND uploads < cap`; settling conditions `fileCount < cap`, so completed files never pass the cap exactly, and a completion that would is deleted and its reservation released. UI: the review shows "n of 10,000 files", the New response dialog says "up to 20 responses", the help article and glossary name both caps.
  - **Quota repair (scope 4):** quota items join the `by-retention` index under bucket `QUOTA` on their first reservation (`retainUntil` = +7 days, `if_not_exists`). A new sweep step (`repairQuota` in `responses-sweep.ts`, after the other steps) recomputes due items from the observer's file and upload items (responses via `by-observer`), writes corrected counters (or just the next check date) conditionally on the counters read before the items, and counts `quotasChecked`/`quotasRepaired` (counts only in the log). `ResponsesSweepRole` gains `ObserverIndex` (Query on `ResponsesTable/index/by-observer` only). Tests: deliberately wrong counters (too high and too low), not-due items untouched, a quota changing mid-check left for the next run, an erased observer's quota not recreated, an error counted and retried.
  - **Docs (scope 5):** `docs/design/request-responses.md` §2 decision 6, §4, §8; `infrastructure/README.md` and `infrastructure/deploy.py` `API_REVIEW_CHECKS` (both new IAM statements, rule 6).
  - **Existing tests changed (not loosened):** `iam-template.test.ts` lists the two new statements exactly; two quota-item and three sweep-result `deepEqual`s include the new fields (`retainBucket`/`retainUntil`, `quotasChecked`/`quotasRepaired`); the fake S3's ListObjectsV2 prefix check also accepts one object key.
  - **Verify:** `npm --prefix api test` → 880 pass, 0 fail; `tools/check.sh --all` OK; `tools/ci.sh` → CI OK. Site tests (vitest) 190/190 in the touched areas.
  - **Deviation:** the ticket asked to map a missing object to 409 via ListBucket; the 403 confirmation by listing is added because the prefix condition may not make S3 answer 404 (to be confirmed at deploy, Follow-ups). Not verifiable without AWS: the real S3 status codes; everything else is covered by tests.
