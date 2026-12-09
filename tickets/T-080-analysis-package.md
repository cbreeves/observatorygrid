---
id: T-080
title: analysis/ package: readers, per-type statistics, zip streaming and type detection, ASTAP wrapper, results schema
milestone: M11 Frame analysis
status: todo
depends: [T-079, T-070]
size: L
model: opus
human_input: none
---
# T-080: analysis/ package: readers, per-type statistics, zip streaming and type detection, ASTAP wrapper, results schema

## Goal
A tested Python package measures every frame type from the pixels and solves science frames through ASTAP, producing rows in the shared results schema.

## Background
Design: `docs/design/frame-analysis.md` §2 decision 1 (pixels, not headers), §3 (measurements per type, readers, solving, summary). Python 3.12; dependencies only from the normal allow-list (astropy, photutils, numpy, scipy, boto3, lz4, zstandard); record their licenses. Untrusted input: readers are bounded and fail with a reason, never crash the run.

## Scope
1. `shared/responses/analysis.ts`: the row and summary schema (TypeScript types + a JSON Schema exported for Python), versioned.
2. Reader interface plus FITS and `.fz` (astropy, memory-mapped). Other formats (XISF and raw via `siril-cli`, SER, ADV, AVI, multi-extension FITS and cubes) are T-098; design the interface so they plug in.
3. Statistics per type (§3 table) with photutils/astropy/numpy; star detection shared by FWHM, HFR, eccentricity, SNR and star count; constants documented.
4. ASTAP wrapper: builds hints from the request target (or a header WCS as a hint only) and the train's scale; runs `astap_cli` as a subprocess with a timeout and a scratch directory; parses its output; maps failures to reasons.
5. Zip streaming: an S3 range-reader that lets `zipfile` read entries one at a time (limits from T-070), and type detection (names, then statistics, `IMAGETYP` as hint; recorded method).
6. Summary computation; CSV and JSON writers.
7. Tests (in `tools/ci.sh` via the venv): synthetic frames for each type with known FWHM, noise, hot pixels and vignetting, checked within tolerances; malformed FITS; zip limits; the ASTAP wrapper with a stub executable (the real solve is T-079's smoke test). No real observation files (rule 7).

## Out of scope
- AWS wiring (T-082), archiving (T-083).

## Acceptance criteria
- [ ] Scope 1–7.
- [ ] Header values never appear as measured results (tested).
- [ ] `tools/ci.sh` passes.

## Verify
```bash
tools/check.sh --area analysis
tools/ci.sh
```

## Follow-ups
-

## Progress log
