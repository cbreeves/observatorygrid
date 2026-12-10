---
id: T-083
title: Archive task: one tar per response in Glacier IR, manifest, delete originals
milestone: M11 Frame analysis
status: todo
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
- [ ] Scope 1–4.
- [ ] `tools/ci.sh` passes.

## Verify
```bash
tools/check.sh --area analysis
npm --prefix api test
tools/ci.sh
```

## Follow-ups
-

## Progress log
