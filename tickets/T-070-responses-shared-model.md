---
id: T-070
title: shared/responses: model, names, categories, header readers, zip directory, checks, license module
milestone: M10 Request responses
status: done
depends: [T-062]
size: L
model: opus
human_input: none
---
# T-070: shared/responses: model, names, categories, header readers, zip directory, checks, license module

## Goal
Pure, dependency-free code in `shared/` that both the API and the site use to validate responses, read file headers safely from byte ranges, list zip contents without decompressing, and check files against a request; plus the versioned license text.

## Background
Design: `docs/design/request-responses.md` §3 (fields, categories, allowed names, keys), §6 (inspection), §9.1 (license text), §2 decision 3 (location only flagged as present). Requests model from T-062 (`shared/requests`). Inputs are untrusted bytes: parsers must be bounded and never throw on garbage (return a structured error).

## Scope
1. `shared/responses/model.ts`: response, file, comment types; statuses and allowed transitions; categories and group rules; name and group sanitizing and validation (§3); S3 key builder; quota constants (200 GB / 1 TB, 100 MB single-PUT limit, 64 MB parts).
2. `shared/responses/fits.ts`: parse FITS header cards from a `Uint8Array` of 2880-byte blocks (stops at `END`, ≤ 20 blocks per HDU, handles the `.fz` second HDU with `ZIMAGE`); returns the §6 properties and `hasLocation`/`hasObserver` booleans, **never the location or name values**.
3. `shared/responses/xisf.ts` (bounded XML header, ≤ 1 MB, no external entities: a minimal attribute scanner, not a DOM parser) and `shared/responses/ser.ts` (178-byte header); `shared/responses/adv.ts` (ADV v2 file header and magic only); DSLR raw and AVI recognized by extension and magic bytes only. Allowed names include the raw and video extensions of `docs/design/request-responses.md` §3; calibration groups carry a `master` flag.
4. `shared/responses/zip.ts`: find the end-of-central-directory record (and Zip64) in a tail buffer, list entries (name, sizes, method); flags: executable extensions, ratio > 100, absolute/`..` paths, too many entries (> 100 000).
5. `shared/responses/checks.ts`: header vs category, filter vs request, exposure vs `maxExposure`, `DATE-OBS` vs the night/windows, location/name present; user-facing warning sentences; `canSubmit` (no executables, no high-ratio entries, ≥ 1 file).
6. `shared/legal/observationLicense.ts`: `version`, `effective`, `text` (from `docs/design/request-responses.md` §9.1; a placeholder marked draft is fine until T-069; T-077 updates it).
7. Tests in `shared/test/` with small synthetic fixtures built in the test (**no real observation files**, CLAUDE.md rule 7): truncated/malformed headers, missing `END`, huge `NAXIS`, zip with comment, Zip64, bomb-like ratios, `..` paths, sanitizing edge cases.

## Out of scope
- AWS code, handlers, UI (T-071–T-076).

## Acceptance criteria
- [x] Scope 1–7 exist; parsers never throw on random bytes (a fuzz-style test with seeded random buffers).
- [x] No location or name value is returned by any reader (tested).
- [x] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test
tools/ci.sh
```

## Follow-ups
- Zips with data prepended (self-extracting stubs) are reported `corrupt`, because the directory offsets are not re-based. Re-basing could be added if observers' tools produce such files.
- T-074: run `inspectFile` with a ranged `GetObject` reader, store the `Inspection` on the file item, and compute `checkFile` warnings at read time (they depend on the request, which can change).
- T-077: replace the draft text in `shared/legal/observationLicense.ts` and set `draft: false`.
- `shared/responses/analysis.ts` (the analysis schema in `frame-analysis.md` §3.5) is not part of this ticket; it belongs with the frame-analysis tickets.

## Progress log
- 2026-12-09: Implemented in `shared/` (the worktree held no earlier work, so this started from scratch).
  - `shared/responses/model.ts`: response, file, comment, license and inspection types; statuses and `STATUS_TRANSITIONS` (the frame-analysis.md flow, plus `removed`/`files-expired` as final states, and a re-run from `analysis-failed`/`archived` back to `analyzing`); categories, group hints, the `master` flag for calibration categories; `sanitizeName`/`sanitizeGroup` (NFC; letters, digits, `. _ - +` and space; leading dots removed; paths dropped); `validateUpload` (§3 extension and mode rules, including the raw and video extensions); `responseKey`/`responsePrefix`; quota and upload constants and `uploadPlan`; `cleanText` and `validateLinks` for notes and comments.
  - Readers (`header.ts`, `fits.ts`, `xisf.ts`, `ser.ts`, `adv.ts`, `magic.ts`, `zip.ts`): bounded, return `{ ok: false, code, message }` instead of throwing, and report location and observer only as booleans. `inspect.ts` picks the reader from the extension through an injected `RangeReader` and returns the stored `Inspection` (zips are summarized to totals, flags and at most 50 flagged entries). `checks.ts`: `checkFile` warnings (type vs category, filter vs request, exposure vs `maxExposure`, `DATE-OBS` vs night/windows, location or name present, unreadable header, zip flags) and `canSubmit`.
  - `shared/legal/observationLicense.ts`: `version`/`effective` 2026-12-09, `draft: true`, the §9.1 text as plain text.
  - `shared/tsconfig.json` now includes `responses/*.ts` and `legal/*.ts`.
  - Tests: `shared/test/responses-{model,readers,zip,checks,fuzz}.test.ts` (40 tests), with synthetic fixtures built in `shared/test/responses-fixtures.ts`. They cover truncated and malformed headers, a missing `END`, huge `NAXIS`, DTD/entity refusal, a zip comment, Zip64, bomb-like ratios, `..` and absolute paths, executables, more than 100 000 entries, and sanitizing edge cases. One test checks that no reader output (including `inspectFile` for every format) contains the planted coordinates or name. The fuzz test uses seeded random and mutated buffers (1 500 cases × every reader and every extension) plus invalid file sizes.
  - Verification: `npm --prefix api test` → 578 pass, 0 fail; `tools/ci.sh` → CI OK (all steps ok, licenses 198 npm + 193 python OK).
  - Deviations and interpretations:
    - Zip mode's one file uses the category `archive` and is stored as `archive.zip`.
    - Only `science` requires a group; an empty group is stored as `_` in the S3 key.
    - Quotas use binary units (200 GiB, 1 TiB, 100 MiB, 64 MiB parts).
    - The location keyword list is wider than §6's (it adds `OBSGEO-H/Z`, `SITEELEV`, `LAT-OBS`, `LONG-OBS`, `ALT-OBS`, `OBSLAT`, `OBSLONG`, `LATITUDE`, `LONGITUD`, and any XISF `Observation:Location:*` / `Observation:Observer:*` property).
    - `canSubmit` also refuses a zip that has not been inspected yet, whose directory could not be read, or that has more than 100 000 entries, because its contents cannot be shown to be free of executables.
    - The ADV reader checks the magic number and version 2 only, as the ticket says.
    - A `date` night covers local noon to noon (±1 h) when a longitude is given, and 00:00 UTC that day to 00:00 UTC two days later when it is not; windows get ±30 min of slack.
