---
id: T-083
title: Archive task: one tar per response in Glacier IR, manifest, delete originals
milestone: M11 Frame analysis
status: done
depends: [T-082, T-074]
size: M
model: opus
human_input: none
---
# T-083: Archive task: one tar per response in Glacier IR, manifest, delete originals

## Goal
After analysis, each response becomes one Glacier Instant Retrieval object with a manifest and license file, and the Standard-storage originals are deleted; retention, removal and erasure act on the archive.

## Background
Design: `docs/design/frame-analysis.md` §4, §2 decision 4. The license record format is from T-072.

## Scope
1. Task entrypoint `archive`: stream files into a tar (category/group layout) plus `analysis.csv`, `analysis.json`, `LICENSE.txt`, `manifest.json` (name, size, SHA-256, tar offset) via multipart upload with `StorageClass: GLACIER_IR`, 128 MB parts with checksums; on success delete the originals and set `archived`; on failure abort the upload and leave originals.
2. Zip mode: copy the zip in place to `GLACIER_IR` (`UploadPartCopy` above 5 GB), side files beside it.
3. Retention sweep (T-074), moderation removal and the erasers delete the archive and side files.
4. Tests with stubbed S3: tar layout and offsets (read back with Python's `tarfile`), large-file part boundaries, failure leaves originals, zip copy path, deletion paths.

## Out of scope
- Downloads (later design).

## Acceptance criteria
- [x] Scope 1–4.
- [x] `tools/ci.sh` passes.

## Verify
```bash
tools/check.sh --area analysis
npm --prefix api test
tools/ci.sh
```

## Follow-ups
- Zip mode: the in-place copy to GLACIER_IR fires the bucket's `s3:ObjectCreated:*` notification, so
  `ObservationInspectFunction` inspects the zip again (ranged reads of up to 16 MB of a Glacier IR object, a few
  cents of retrieval per response; the result is the same). It could ignore `ObjectCreated:Copy` events, or
  objects whose response is `archived`.
- A future download design can read single files with ranged GETs using the file items' `archive.offset`/`size`
  (or `manifest.json`); nothing reads them yet.

## Progress log
- 2026-12-10: Implemented (no earlier partial work was on the branch; the interrupted run had left no changes).
  - `analysis/frame_analysis/archive.py` (new): `Archiver` for the `archive` command. Frames mode streams every
    file (ranged-GET retries, SHA-256 while streaming, size checked) into a pax `archive.tar` under
    `responses/<req>/<resp>/` in the files' category/group layout, then `analysis.csv`, `analysis.json`,
    `LICENSE.txt` and, last, `manifest.json` (name, size, SHA-256, data offset in the tar, kind, fileId). The tar
    goes up by one multipart upload with `StorageClass: GLACIER_IR`, 128 MB parts, each sent with
    `ChecksumSHA256`. After `CompleteMultipartUpload`: each file item gets `archive` (key, member, offset, size,
    SHA-256), the response becomes `archived` with `archive` (conditional on `analyzed`/`analysis-failed`), then
    the originals are deleted. Any failure (or SIGTERM, exit 3) aborts the upload; originals untouched. A status
    change during the upload (moderation) deletes the just-written archive objects. A retried task on an
    `archived` response only finishes the deletes. Zip mode: side files stored beside the zip (Standard), then
    the zip copied in place to GLACIER_IR (`CopyObject` ≤ 5 GB, `UploadPartCopy` above; abort on failure); a zip
    already in GLACIER_IR is not copied again. `LICENSE.txt`: version, acceptance time, licensees and the text
    from `frame_analysis/licenses/observation-license-<version>.txt` (new; included in the image via
    `analysis/.dockerignore`); the observer's name is deliberately not written (erasure pseudonymizes it on the
    response and could not rewrite the archive).
  - `task.py`: `archive` command wired (`run_archive`: exit 0/1/3, logs codes and class names only);
    `DynamoStore.archive_file` and `archived`. The task role already had the needed S3 actions (no IAM change).
  - API: `shared/responses/model.ts` `ARCHIVE_OBJECT_NAMES`/`archiveKeys`; `api/src/lib/response-files.ts`
    `deleteArchive` (by key, DeleteObject only), called first in `purgeFiles`, so moderation removal and both
    erasure paths (researcher's responses, observer's unsubmitted ones) delete the archive objects. The retention
    sweep already deletes everything under the response prefix (now tested for archived responses).
  - Tests: `analysis/test/test_archive.py` (23: tar layout and offsets read back with `tarfile`, part boundaries
    and per-part checksums, failed read/part/size → abort with originals kept, dropped connection resumed with a
    range, SIGTERM, analysis-failed, other statuses, removed-while-archiving, retried task, license errors, zip
    copy and part-copy paths, DynamoStore writes, exit codes); API: moderation of an archived response, erasure
    of archives, sweep of archived tar and zip responses; `shared/test/responses-archive.test.ts` (Python and TS
    name lists match; the image's license text equals `shared/legal/observationLicense.ts`). Updated (not
    weakened) the two tests that asserted the old placeholder: `test_task.Main` and the container smoke check now
    require `archive` to refuse to start without its environment, and the smoke check also confirms the license
    texts are in the image (it caught the `.dockerignore` gap).
  - Docs: `analysis/README.md`, `infrastructure/README.md` (archive task description), comments in
    `infrastructure/analysis.yaml` and `responses-sweep.ts`. No deploy.py change (no new step).
  - Verify: `tools/check.sh --area analysis` OK (194 analysis tests, smoke incl. ASTAP solve); `npm --prefix api
    test` 837/837 pass; `tools/ci.sh` → CI OK.
  - Not verifiable without AWS: real S3 behaviour of GLACIER_IR multipart with SHA-256 part checksums, in-place
    copy of large zips, and KMS on the archive; covered by T-085 (deploy and check, human).
