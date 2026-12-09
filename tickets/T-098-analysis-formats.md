---
id: T-098
title: Analysis formats: siril-cli and ffmpeg conversion, ADV and SER readers, MEF and cubes, Bayer, masters and stacks
milestone: M11 Frame analysis
status: todo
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
- [ ] Scope 1–7.
- [ ] `tools/ci.sh` passes.

## Verify
```bash
tools/check.sh --area analysis
tools/ci.sh
```

## Follow-ups
-

## Progress log
