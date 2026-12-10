---
id: T-080
title: analysis/ package: readers, per-type statistics, zip streaming and type detection, ASTAP wrapper, results schema
milestone: M11 Frame analysis
status: done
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
- [x] Scope 1–7.
- [x] Header values never appear as measured results (tested).
- [x] `tools/ci.sh` passes.

## Verify
```bash
tools/check.sh --area analysis
tools/ci.sh
```

## Follow-ups
- **License decision for the human (scipy/photutils):** the scipy 1.18.1 manylinux wheel (a hard dependency of
  photutils 3.1.1) bundles `libquadmath` (LGPL-2.1-or-later) in `scipy.libs/`; numpy's wheel bundles only
  libgfortran (GPL-3 with the GCC runtime exception, already accepted). Rule 1 excludes LGPL, so this ticket
  did not add scipy or photutils (see the log). If the human admits scipy's bundled runtime libraries (dynamic
  libraries, unmodified, never distributed outside the image), a later ticket could swap `stats`'s numpy star
  measurement for photutils' and needs a `tools/license-exceptions.json` entry.
- Install `frame_analysis` and `requirements.txt` in the analysis image and add a smoke step that runs the
  package on a synthetic frame end to end with the real `astap_cli` (T-082, or a small ticket before it).
- boto3 is not a dependency yet: `zipstream.S3RangeReader` takes an injected client. T-082 adds boto3 (Apache-2.0,
  with botocore, s3transfer, jmespath, python-dateutil, urllib3) to `analysis/requirements.txt` when it wires S3.
- Zip mode puts the entry's folder in `group`, and the summary takes a science group's first part as the target
  (right for frames mode's "target/filter"; in zip mode it's the folder name). T-099/T-100 (request-fit by
  target) should match zip folders to the request's targets.

## Progress log

### 2026-12-10 — done
The earlier interrupted run left no changes; started from the clean branch.

**Done**
- `shared/responses/analysis.ts` (exported from `index.ts`): versioned (`ANALYSIS_SCHEMA_VERSION = 1`) row,
  summary and document types; reason, flag and type enums; `ANALYSIS_JSON_SCHEMA` (draft 2020-12, closed
  objects, every property required, nullable ones say so) carrying `x-schemaVersion` and `x-csvColumns`
  (`ANALYSIS_CSV_COLUMNS`, so the site's export can match `analysis.csv`). Measured sections (`image`,
  `science`, `bias`, `dark`, `flat`) hold pixel measurements only; header values live in `headerHints` and the
  one summary total named `integrationSecondsFromHeader`. `shared/test/responses-analysis.test.ts` checks the
  schema against the TypeScript types in both directions, that no measured field is named after a header value,
  that the CSV columns resolve, and that the Python copy `analysis/frame_analysis/analysis.schema.json` is current
  (`UPDATE_ANALYSIS_SCHEMA=1 npm --prefix api test` regenerates it).
- `analysis/frame_analysis/`: `readers` (Reader protocol + FITS/.fz reader: memory-mapped, BZERO/BSCALE/BLANK
  applied by hand because astropy can't scale a memory map, HDUs parsed lazily with a cap of 16, header
  validated before data, 40 GB/150 MP bounds, damaged cards skipped), `stats`, `detect`, `hints`, `astap`,
  `zipstream`, `analyze`, `summary`, `writers`, `schema` (a small JSON Schema validator; every row, summary and
  document is validated before it's written). Module roles and constants: `analysis/README.md` and each
  module's docstring.
- Star measurement (shared by star count, FWHM, HFR, eccentricity, SNR): tiled sigma-clipped background,
  Gaussian-smoothed peak detection at 5σ, adaptive Gaussian-weighted moments (exact covariance for a Gaussian
  star), HFR on a 4×4 sub-pixel cumulative profile, SNR by the CCD equation with gain 1 e⁻/ADU (gain unknown
  from pixels); hot pixels (σ < 0.6 px), noise peaks (SNR < 5) rejected; saturated stars counted, left out of
  medians. Clipped σ corrected for the 3σ truncation (×1/0.98658).
- Type detection: category → names (file, then folders innermost out; dark-flat variants, camel case) →
  statistics (stars → science; high, smooth level → flat; low level → bias/dark by hot-pixel share) → IMAGETYP
  only to separate bias from dark or when statistics can't decide; method recorded. Flags:
  `image-type-mismatch`, `header-wcs-mismatch` (header WCS center > max(1′, 10 % of the field height) from our
  solution).
- ASTAP wrapper: target (else header WCS) and train scale → `-ra` (hours) `-spd` `-fov` `-r` (2 × FOV, ≤ 30°);
  frame written as a bare float FITS (no WCS/pointing keywords) into a temporary scratch directory, removed
  after; `subprocess.run` with a fixed argv, no shell, timeout 60 s; `.ini` parsed (CD matrix, or CDELT+CROTA);
  exit codes 1/2/16/32/33/34, timeout, missing executable, no output and unreadable results mapped to reasons;
  the solver's own text never reaches the row. No hints → `no-hints` (never blind), no scale → `no-scale`.
- Zip streaming: `S3RangeReader` (seekable raw file over ranged GETs, 8 MiB chunks, injected client);
  `open_zip` checks the end records first (directory ≤ 8 MB, ≤ 100 000 entries) and the archive ratio ≤ 100;
  per entry unsafe paths, executables, encryption, unknown methods, > 40 GB and ratio > 100 are skipped with
  reasons; extraction stops past the declared size and returns the SHA-256. The constants are checked against
  `shared/responses/zip.ts` by a test.
- Tests (in `tools/ci.sh` "analysis tests" via `analysis/.venv`), 85 in total, all on synthetic data:
  `test_readers` (sample types, scaling, .fz, not-FITS, truncated, hostile headers incl. a 200000² claim,
  cubes, multi-extension, all-NaN, unsupported formats, 120 random-damage cases never ending in an exception or
  `internal-error`), `test_stats` (FWHM 2.2–6.5 px within 3 %, HFR = FWHM/2 within 5 %, positions < 0.1 px,
  eccentricity within 0.03, background/noise, SNR vs. the CCD equation within 5 %, hot pixels and saturated
  stars, gradients, bias read noise within 3 %, exact hot-pixel count, flat vignetting vs. the model, NaNs;
  name/statistics/hint detection), `test_astap` (stub executable: argv and units, bare frame, scratch cleanup,
  solution parsing, target in/out of field, every failure reason, timeout), `test_zipstream` (fake S3 client:
  ranged reads fetch about one entry, limits, encryption, unknown method, lying sizes, damaged and Zip64
  archives, constants vs. zip.ts), `test_analyze` (a 14-entry zip end to end through ranged reads with
  summary, dark signal 0.5 ADU/s recovered, JSON and CSV with formula-safe names; frames mode with groups;
  header WCS as hint and mismatch flag; unexpected errors become rows; schema validator).
- **Header values never appear as measured results:** `test_analyze.HeaderNeverMeasuredTest` analyzes the same
  pixels under a header full of plausible values (EXPTIME, FILTER, IMAGETYP, FWHM, HFR, MEDIAN, SATURATE,
  DATAMIN/MAX, STARS, SNR, a WCS, GAIN, …), under a different one and under none, for every type and for
  type detection: the measured sections are identical and contain none of the header's numbers or words; the
  summary's measured fields are identical too. The shared test checks no measured field is named after a
  header value.

**Deviations**
- **No photutils or scipy** (the ticket's Background lists them as allowed). scipy's wheel bundles
  libquadmath (LGPL-2.1-or-later), which rule 1 excludes; rather than block the ticket, the star measurement
  is written with numpy (+ astropy), which the tests show meets the tolerances. The decision for the human is
  under Follow-ups. `analysis/requirements.txt` is unchanged apart from its comment, so no new licenses.
- **No boto3** yet: the S3 client is injected (tests use a fake); T-082 adds boto3 when it wires S3.
- Multi-image FITS, data cubes with more than one plane and the other formats give a `skipped`/`failed` row
  with a reason (`unsupported-layout`, `unsupported-format`) until T-098, as the scope says.

**Verification**
- `tools/check.sh --area analysis` → OK (analysis tests: Ran 85 tests; python-security: 39 files clean;
  analysis smoke OK).
- `tools/ci.sh` → CI OK (api tests 666 pass incl. the shared schema tests; python tests 162; analysis tests 85;
  iac-security, python-security, licenses: 198 npm + 202 python packages OK).

