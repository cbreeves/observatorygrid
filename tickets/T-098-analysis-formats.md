---
id: T-098
title: Analysis formats: siril-cli and ffmpeg conversion, ADV and SER readers, MEF and cubes, Bayer, masters and stacks
milestone: M11 Frame analysis
status: done
depends: [T-080]
size: L
model: opus
human_input: none
---
# T-098: Analysis formats: siril-cli and ffmpeg conversion, ADV and SER readers, MEF and cubes, Bayer, masters and stacks

## Goal
Every accepted file format is analyzed, color sensor data is measured correctly, and master or stacked frames are recognized.

## Background
Design: `docs/design/frame-analysis.md` §3 (readers and conversion table), §3.1 (Bayer), §3.2 (masters/stacks), §5 (Siril, FFmpeg under the exception: subprocess only). Conversions proven in T-079. No real observation files in the repository (CLAUDE.md rule 7): fixtures are synthetic, generated in tests.

## Scope
1. Conversion layer: `siril-cli` for XISF and DSLR raw → temporary FITS in the scratch directory (deleted after analysis; originals untouched), with timeouts and error mapping; `ffmpeg` for AVI → raw frames on a pipe (frame size and pixel format from `ffprobe`).
2. Own readers: SER (frames, timestamp trailer), ADV v2 from the published specification (frames, timestamps, status channel; bounded and fuzz-tested). Record the specification's source in the progress log.
3. Multi-extension FITS and cubes: one row per image HDU or plane, with an index.
4. CFA detection (conversion output, `BAYERPAT` hint, statistical 2×2 test) and measurement on the 2×2 superpixel or green plane; per-channel calibration statistics.
5. Master/stacked detection (§3.2) and the uploader's `master` flag honoured; adapted statistics.
6. Video: statistics of sampled frames, timestamp presence and frame rate.
7. Tests: synthetic files per format (a minimal XISF writer for tests), CFA mosaics with known FWHM, masters with known noise reduction, malformed ADV/SER, conversion failure paths with a stub executable.

## Out of scope
- Quality flags (T-099); photometry (M13).

## Acceptance criteria
- [x] Scope 1–7.
- [x] `tools/ci.sh` passes.

## Verify
```bash
tools/check.sh --area analysis
tools/ci.sh
```

## Follow-ups
- **ADV compressed and ROI layouts:** QUICKLZ and LAGARITH16 frames and IMAGE-ROIS layouts get an
  `unsupported-layout` row. Lagarith16 is MPL-2.0 (AdvCore) and could be ported or reimplemented; QuickLZ's
  reference code is GPL/commercial, so it would need a clean-room implementation from a format description or a
  decision under rule 1. A ticket should decide (and find out how common compressed ADV files are in IOTA practice).
- **ADV CALIBRATION stream:** only MAIN frames are analyzed; calibration frames recorded in an ADV file could become
  their own rows (bias/dark/flat).
- **Multi-image XISF:** siril-cli opens the first image only, so the other images of a multi-image XISF file are not
  analyzed (the row covers the first). A later ticket could extract the others (e.g. Siril's `split`/sequence
  commands) or note it on the row.
- **SER 16-bit byte order** is decided from the data (range for depth < 16, smoothness otherwise); only flat or pure
  noise 16-bit frames fall back to the header field. Worth checking against real capture files from FireCapture,
  SharpCap and others when the human has some (never committed: rule 7).
- **Statistical CFA test without a pattern** gives channels P00…P11 and no `relativeToGreen`; a mono sensor with
  strong even/odd column offsets (≥ 2 % of the level) would be taken for a mosaic. Real-data checks would tell
  whether the 2 % threshold needs tuning.
- **Superpixel measurement of small stars:** below about 3.5 px FWHM (sensor pixels) the superpixel stars approach
  the detector's minimum size and FWHM reads a few percent high (3.0 px → 3.2 px in a check); tested tolerance is
  3 % for 4–6.5 px.
- The uploader already stores `master` (shared/responses/model.ts); T-082 must pass it to
  `analyze_file(master=…)`, and `converters`/`scratch` in the `Context`.
- T-084/T-101: the results table can show the new row fields (`format`, `conversion`, `color`, `channels`, `stack`,
  `video`, `part`/`index`); in analysis.csv `channels` is one column (`channel=R median=… noiseAdu=…
  relativeToGreen=…`, `;` between channels), which the site's export should match.

## Progress log

### 2026-12-10 — done
The earlier interrupted run left no changes (clean branch, no diff); started from T-080's state.

**Specification sources**
- ADV: "FSTS and ADV File Formats, Version 2.1 Specification", ADV Standard Working Group, 04-May-2020,
  http://www.hristopavlov.net/adv/AdvFileFormat-v2.1.pdf (linked from http://www.hristopavlov.net/adv/spec.html;
  fetched 2026-12-10, not committed). Read and writer written from it (Tables 3–18); no ADVLib code used.
  Where the specification is inconsistent we followed its field list: the index entry is 20 bytes (Table 9; Table 8
  says "Bytes16"), the STATUS configuration's entry count follows the UInt64 accuracy (Table 16 lists offset 0x05),
  and an index offset is accepted pointing at the frame magic or just after it.
- SER: the SER format description (Lucam Recorder format v3, as published with SER Player), the same layout as
  `shared/responses/ser.ts`.
- XISF test files: the existing T-079 writer (`analysis/test/synth/xisf.py`, from the XISF 1.0 specification).

**Done**
- Schema v2 (`shared/responses/analysis.ts`, copy regenerated): row fields `index`, `format`, `conversion`, `color`
  (layout, pattern, method, measuredOn), `channels`, `stack` (kind, method, `framesFromHeader`), `video` (frames,
  `framesFromHeader`, sampling, timestamps, time source, frame rates, duration, ADV status channel and GPS-fix
  frames); bias gains `noiseAdu`, `rowPatternAdu`, `columnPatternAdu` and `readNoiseAdu` is null for masters;
  reasons `conversion-failed`, `converter-missing`, `timeout`; summary `calibration.masters`, `stacked`, `videos`.
  The shared test checks the new objects against the TypeScript types. Nothing in api/ or site/ used v1 yet.
- `frame_analysis.readers`: multi-extension FITS and cubes (one row per image HDU and plane, `part` and `index`;
  NAXIS3 = 3 read as RGB; ≤ 64 HDUs, ≤ 1000 images per file, compressed cubes bounded like one frame); BAYERPAT
  with ROWORDER and XBAYROFF/YBAYROFF; the astropy warning filter no longer stays set across yields.
- `convert`: siril-cli for XISF and DSLR raw (original symlinked as `input.<ext>` in a fresh scratch directory, fixed
  script, output read then the directory removed), ffprobe + ffmpeg for AVI (demuxer forced to `avi`, `file:` paths,
  frames streamed and sampled, watchdog timeout); failure mapping; no program output reaches a row.
- `ser`, `adv`: our own readers (bounded by the file size; ADV walks files without an index; ADV metadata, which may
  hold the site's coordinates, is never read). `color`: CFA detection and superpixel/green-plane measurement,
  per-channel calibration statistics. `stack`: masters and stacked lights (§3.2). `analyze`: video rows (medians of
  sampled frames, solve once on the frame with most stars), `master` argument, colour-aware science measurement
  (solve on the superpixel image, scale and sizes in sensor pixels). `summary`: masters, stacked, videos; stacked
  lights don't add to a group's integration; master biases are left out of the median read noise.
- Tests (all synthetic): `test_formats` (MEF and cubes incl. compressed, RGB cubes, image cap, damaged HDU; Bayer
  pattern handling; FWHM 4/5/6.5 px through an RGGB mosaic recovered within 3 % in sensor pixels with BAYERPAT and
  by the statistical test; mono frames never taken for mosaics; per-channel flat balance and colour-bias offsets;
  masters: noise reduction √25 within 5 %, row pattern recovered, uploader flag, NCOMBINE/IMAGETYP/STACKCNT, a
  64-frame master flat stored as integers recognized while single flats at gains 0.5–16 e⁻/ADU are not,
  normalized singles vs averages, a stacked light keeps its FWHM; summary counts). `test_video_convert` (SER and ADV
  frames, layouts, byte order, colour, timestamp states, truncation, malformed headers, 120-case random damage each
  with no `internal-error` and no hang, hostile ADV counts/offsets, site metadata never in a row; video rows; zip
  entries; siril-cli and ffmpeg through stub programs with every failure path and scratch cleanup; the real
  siril-cli on a synthetic DNG when installed, which ran here with Siril 1.2.1; real XISF and ffmpeg tests skip
  here: local Siril 1.2.1 has no XISF reader and ffmpeg isn't installed).
- Our exact siril-cli, ffprobe and ffmpeg commands were also run by hand in the local analysis image
  (`observatorygrid-analysis:local`: Siril 1.4.5, FFmpeg 9.1; `--network none`, read-only, no capabilities):
  zstd+shuffle XISF → FITS pixel-exact through `FitsReader`, Y800 and BGR24 AVI → `gray`/`rgb24` pixel-exact, and
  `parse_probe` reads the real ffprobe JSON.
- Docs: `analysis/README.md` (modules, conversions, ADV source), package docstrings.

**Deviations**
- `test_analyze.HeaderNeverMeasuredTest`'s header "full of plausible values" held `BAYERPAT`. BAYERPAT is now a
  design-approved input to the CFA method (§3.1), so it changes *how* a frame is measured (superpixel), not what
  values are copied. It was replaced in that header by ROWORDER/XBAYROFF (still inert without BAYERPAT), and the
  BAYERPAT case got its own test (`test_bayerpat_chooses_the_method_and_no_header_value_becomes_a_result`: two
  patterns, identical measurements). No assertion was removed or loosened.
- Tests that expected T-080's "later version" behaviour were updated to the new behaviour: the hostile 4×4×3 cube
  case (now a valid RGB image) became three hostile cube cases (huge NAXIS3 → truncated, NAXIS4 → unsupported,
  NAXIS3 = 0 → empty); the "several images wait for T-098" test now checks only the no-image and lone-extension
  cases (multi-image files are covered in `test_formats`); the "other formats are skipped" test lists formats that
  remain unsupported (txt, bin, png, jpg, tif); the schema version test expects 2.
- Compressed and ROI ADV layouts are not decoded (Follow-ups); AVI timing is always "none" as the design says.

**Verification**
- `tools/check.sh --area analysis` → check OK (analysis tests: Ran 134 tests, 2 skipped as above; python-security:
  49 files clean; analysis smoke ok).
- `tools/ci.sh` → CI OK (api tests incl. the shared schema tests; python tests 177; analysis tests 134;
  iac-security; python-security; licenses 199 npm + 202 python packages; no new dependencies).

