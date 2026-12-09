---
id: T-070
title: shared/responses: model, names, categories, header readers, zip directory, checks, license module
milestone: M10 Request responses
status: todo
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
- [ ] Scope 1–7 exist; parsers never throw on random bytes (a fuzz-style test with seeded random buffers).
- [ ] No location or name value is returned by any reader (tested).
- [ ] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test
tools/ci.sh
```

## Follow-ups
-

## Progress log
