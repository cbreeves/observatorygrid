# analysis/ — frame-analysis container image

Design: `docs/design/frame-analysis.md`. Third-party programs, data, versions, checksums, licenses and
credits: [`THIRD-PARTY.md`](THIRD-PARTY.md). This directory holds the image definition (T-079), the
analysis package `frame_analysis/` (T-080), the analyze task that runs it in the pipeline (T-082), the archive task
(T-083) and their tests.

```
Dockerfile          the image: ASTAP CLI + D50 star database (WITH_D50=0 omits it), siril-cli, ffmpeg, Python with
                    requirements.txt and frame_analysis/, and the task commands `analyze` and `archive` on PATH
THIRD-PARTY.md      versions, sources, checksums, licenses as found, credits
bootstrap.sh        analysis/.venv with requirements.txt (pinned; license-checked by tools/ci.sh; also in the image)
frame_analysis/     the analysis package (below)
test/test_*.py      unit tests (tools/ci.sh "analysis tests", tools/check.sh --area analysis)
test/synth/         synthetic test files: XISF, DNG, AVI, SER and ADV writers, star-field renderer, frames of
                    every type, CFA mosaics and masters
test/astap_stub.py  a stand-in for astap_cli in the unit tests
test/converter_stub.py  stand-ins for siril-cli, ffprobe and ffmpeg in the unit tests
test/smoke.sh       container smoke test (tools/check.sh --area analysis; not in tools/ci.sh)
```

## The `frame_analysis` package

| Module | Does |
| --- | --- |
| `readers` | file → images. FITS and `.fz` with astropy, memory-mapped, HDUs parsed lazily (at most 64): one row per image HDU and per cube plane (`part`, `index`); NAXIS3 = 3 is read as RGB. BAYERPAT (with ROWORDER, XBAYROFF/YBAYROFF) marks a CFA mosaic. Bounded: 40 GB per file, 150 MP per frame, 1000 images per file. Every failure is a `ReadFailure` with a schema reason code |
| `convert` | `siril-cli` (XISF, DSLR raw → a temporary FITS in the scratch directory, removed after; the original is only linked) and `ffprobe`/`ffmpeg` (AVI → raw frames on a pipe, AVI demuxer forced); timeouts; missing program, timeout and failure → `converter-missing`, `timeout`, `conversion-failed` |
| `ser`, `adv` | our own video readers: SER (frames, byte order decided from the data, colour, timestamp trailer) and ADV v2 from the ADV 2.1 specification (uncompressed layouts, UTC times, status channel and GPS fix; files without an index are walked; metadata tables, which may hold the site, are never read). A video is one row: every 100th frame (at most 50) measured, medians reported, with frame count, timestamps and frame rate |
| `color` | CFA detection (conversion, format header, BAYERPAT, or a statistical 2×2 test); stars measured on the 2×2 superpixel (sizes reported in sensor pixels) or an RGB image's green plane; per-channel statistics for calibration frames |
| `stack` | masters and stacked lights: the uploader's master flag, IMAGETYP/NCOMBINE/STACKCNT hints, or statistics (non-integer ADU, noise far below a single frame's); a master bias has no read-noise estimate but its row/column pattern |
| `stats` | per-type statistics (design §3) with numpy; the shared star measurement (background mesh, detection, adaptive moments → FWHM, eccentricity; HFR; SNR); every constant documented in the module |
| `detect` | frame type: the observer's category; in zip mode folder/file names, then statistics, IMAGETYP only as a hint; the method is recorded |
| `hints` | header values (`DATE-OBS`, `EXPTIME`, `FILTER`, `IMAGETYP`, a WCS), cleaned and bounded, **hints only** (design decision 1) |
| `astap` | the `astap_cli` wrapper: hints from the request target (or a header WCS), scale from the train; a bare FITS in a scratch directory; timeout; `.ini` parsing; exit codes → reasons |
| `zipstream` | `S3RangeReader` (ranged GETs through an injected client) so `zipfile` reads one entry at a time; the T-070 limits (constants checked against `shared/responses/zip.ts`) |
| `analyze` | file or zip → rows of the results table; a bad file becomes a `failed`/`skipped` row, never a crash |
| `trails` | satellite and aircraft trails: a Hough transform on the background-subtracted, star-masked image (block-averaged to ≤ 1024 px), candidates verified along the line (length, fill, narrowness); row and column defects ignored |
| `quality` | once every row is written: `apply(rows)` adds each row's `quality` section and the quality flags (`clouds`, `trail`, `elongated`, `drift`, `focus`, `duplicate`; design §3.3); `completeness(rows)` checks darks, flats and their calibration per science group with "what would fix it" sentences (§3.4). Every threshold is a named constant documented in the module |
| `calibration` | in-memory calibration of lights for photometry (T-103; `docs/design/photometry.md` decision 2): the groups and matching of `quality.completeness`; masters built (per-pixel sigma-clipped median, streamed through the scratch directory and combined in strips under a memory budget) or the uploaded masters used; darks scaled by exposure with a bias; flats calibrated with dark-flats or bias and normalized per CFA channel or RGB plane; `Calibrator.calibrate(row, frame)` returns the pixels and a record of what was applied and what is missing. Calibrated frames are never stored or delivered |
| `times` | frame times (decision 4 of `docs/design/photometry.md`): mid-exposure from `DATE-OBS` + `EXPTIME`/2, SER trailer ticks or ADV UTC stamps, labelled by source; BJD_TDB with astropy's `light_travel_time` (builtin ephemeris, IERS never downloaded) and airmass (Pickering 2002) from the site rounded to 1°, or the geocentre without a site |
| `photometry` | the photometry engine (T-104), numpy only: soft-edged circular apertures and a sigma-clipped annulus; registration of each frame to the reference by a similarity transform (offset voting at 0° and 180° for a meridian flip, then least squares); the reference's comparison candidates (±2 mag, unsaturated, away from edges and neighbours); the ensemble chosen by iterative rejection of variable stars (3–20); the aperture radius (1.0–3.0 × FWHM) with the lowest point-to-point scatter; CCD-equation errors; standardized magnitudes on the catalogue zero point when comparison magnitudes exist; the photometry image of a colour mosaic (its greens, or the 2×2 superpixel) or an RGB image (its green plane) |
| `photometry_task`, `photometry_writers` | the `photometry` command: the response's science frames and timed videos grouped into series (target, filter, size, layout), each calibrated in memory, solved once (the reference) with `astap`, measured frame by frame with the quality flags as exclusions; `PHOT#<key>#<series>#<n>` rows with the run, progress and a summary on the response; `photometry.csv`, `photometry.json` and `comparison-stars.csv` for the archive. Comparison magnitudes from the request's `COMP#` items (AAVSO VSP) when present |
| `summary`, `writers` | the response summary (with the completeness report and flag counts; run `quality.apply` on the rows first); `analysis.json` and `analysis.csv` |
| `task` | the Fargate tasks' entry point (`analyze`, `photometry`, `archive`, `check`): reads the response and its file items from ResponsesTable, streams each file from S3 (a zip entry by entry) to the scratch directory, writes the rows as each file or entry finishes (`ANALYSIS#<key>#<fileId>#<unit>#<n>`, the last marked `final`, so a retried task skips what is done), progress on the response, then the summary and status `analyzed`. Stops between units on SIGTERM (exit 3: Step Functions retries). Logs counts and error class names only. `photometry` runs `photometry_task` (only for a response with a `photometryCase`; the state machine asks for it), `archive` runs `archive` below |
| `archive` | the archive task (design §4, T-083): an `analyzed` or `analysis-failed` response's files streamed into one pax `archive.tar` (category/group layout, then `analysis.csv`, `analysis.json`, the photometry files when the current run's photometry finished, `LICENSE.txt` and, last, `manifest.json` with each member's name, size, SHA-256 and data offset) by multipart upload to `GLACIER_IR`, 128 MB parts with SHA-256 checksums; then the file items point at their members, the status becomes `archived`, and the originals are deleted. Zip mode: the zip copied in place to `GLACIER_IR` (`UploadPartCopy` above 5 GB), the side files beside it. A failed read or part aborts the upload and leaves the originals; SIGTERM too (exit 3). `licenses/observation-license-<version>.txt` holds each Observation License version's text for `LICENSE.txt` (`shared/test/responses-archive.test.ts` checks it against `shared/legal/observationLicense.ts`) |
| `schema` | `analysis.schema.json`, the copy of `shared/responses/analysis.ts`'s JSON Schema (regenerate with `UPDATE_ANALYSIS_SCHEMA=1 npm --prefix api test`), and a small validator every row and summary passes |

In the pipeline (T-082) the state machine runs the image's `analyze` command with `REQUEST_ID` and
`RESPONSE_ID`; `OBSERVATIONS_BUCKET` and `RESPONSES_TABLE` come from the task definition. The request's targets
(solver hints) and the train's image scale are read from the response item, where the API put them at submit.

photutils is not used: it requires scipy, whose wheels bundle libquadmath (LGPL-2.1-or-later), outside the
allow-list (CLAUDE.md rule 1). The star measurement (T-080) and the aperture photometry (T-104) are written with numpy instead.

**Never pushed from a session, never distributed** (CLAUDE.md rules 1 and 2). The human builds and
pushes the image to the account's private ECR repository with `deploy.py analysis-image` (T-081).

## Build and smoke test

The D50 star database (about 900 MB) is installed by default; `WITH_D50=0` (a Dockerfile build
argument, also read by `smoke.sh`) leaves it out, and the smoke test's solve step then only proves
`astap_cli` runs and says it skipped. The database and the test extract `test/fixtures/gaia_dr3_m67.csv`
are Gaia DR3 data, admitted for non-commercial use only: ESA's authorisation must be recorded in
`THIRD-PARTY.md` before ObservatoryGrid charges for anything (CLAUDE.md rule 1).

```bash
docker build -t observatorygrid-analysis:local analysis/   # first build: several hundred MB of downloads, minutes
analysis/test/smoke.sh                                     # or: tools/check.sh --area analysis
WITH_D50=0 analysis/test/smoke.sh                          # without the D50 star database (no solve)
analysis/test/smoke.sh --only xisf --keep                  # one check, keep build/analysis-smoke-*/
```

The smoke test runs every tool with `--network none`, a read-only root file system, all capabilities
dropped and an unprivileged user, as the Fargate task will.

## Plate solving with `astap_cli`

ASTAP needs hints for fast, reliable solving; we always give them (no blind solving).

| Option | Meaning | From |
| --- | --- | --- |
| `-f FILE` | the frame (FITS; also TIFF/PNG/JPEG). The CLI build can't read XISF or raw: convert with siril-cli first | |
| `-ra H` | hint: field center right ascension, in **hours** | request target, or a header WCS |
| `-spd D` | hint: field center **south pole distance** in degrees (declination + 90) | as above |
| `-fov D` | hint: **image height** in degrees (0 = auto) | the train's pixel scale × image height |
| `-r D` | search radius around the hint, degrees | 2 × the FOV (design §3) |
| `-z N` | downsample before solving (0 = auto) | 0 |
| `-s N` | maximum stars used (default 500) | default |
| `-d DIR -D d50` | database directory and name | `/opt/astap`, `d50` |
| `-wcs` | also write `FILE.wcs` as a FITS header in Astrometry.net's style | always |

**Database:** D50 (5,000 stars/deg²), which ASTAP documents for fields 6° > FOV > 0.2°: our target range
is 0.2°–5°. D80 (8,000 stars/deg², 1.3 GB) only adds fields down to 0.15°, which the design doesn't need.

**Results:** next to the input, `FILE.ini` (`KEY=VALUE` lines) and `FILE.wcs`. In the `.ini`,
`PLTSOLVD=T` means solved; then `CRPIX1/2` (the reference pixel, which ASTAP puts at the image
center), `CRVAL1/2` (degrees), `CD1_1…CD2_2`, `CDELT1/2` and `CROTA1/2`; `ERROR=` and `WARNING=`
carry the reasons when it fails or doubts. Center = the WCS at pixel ((W+1)/2, (H+1)/2); pixel scale
= √|det CD| × 3600 ″/px. `analysis/test/smoke.py` (`parse_ini`, `compare_solution`) does exactly this.

**Timeouts:** `timeout 60 astap_cli …` per frame (design §3), with the caller's own timeout a little
longer; a frame that times out is "not solved: timeout".

## Conversions

- **XISF → FITS** and **DSLR raw → CFA FITS**: `siril-cli -d DIR -s SCRIPT` with the script
  `requires 1.2.0` / `setext fits` / `load input.xisf` / `save output` (`frame_analysis.convert`). Siril writes FITS rows bottom-up
  (`ROWORDER = 'BOTTOM-UP'`, FITS's own convention); flip to compare with XISF's top-down rows.
  Siril opens the **first** image of a multi-image XISF file.
- **AVI → raw frames**: `ffprobe -v error -f avi -select_streams v:0 -show_entries stream=… -of json file:FILE`,
  then `ffmpeg -nostdin -v error -f avi -i file:FILE -map 0:v:0 -f rawvideo -pix_fmt gray|gray16le|rgb24|rgb48le pipe:`;
  AVI has no reliable timestamps (design §3).
- **ADV** is read by our own code, from "FSTS and ADV File Formats, Version 2.1 Specification" (ADV Standard
  Working Group, 2020, http://www.hristopavlov.net/adv/AdvFileFormat-v2.1.pdf). Compressed layouts (QuickLZ,
  Lagarith16) and ROI layouts are not read yet: such files get an `unsupported-layout` row.
