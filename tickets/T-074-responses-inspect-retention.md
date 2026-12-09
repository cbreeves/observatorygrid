---
id: T-074
title: Inspection on arrival and the retention sweep
milestone: M10 Request responses
status: todo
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
- [ ] Scope 1–4.
- [ ] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test
tools/ci.sh
```

## Follow-ups
-

## Progress log
