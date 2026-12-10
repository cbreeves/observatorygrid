---
id: T-103
title: In-memory calibration: masters from uploads or uploaded masters, CFA-aware
milestone: M13 Photometry
status: done
depends: [T-099]
size: M
model: opus
human_input: none
---
# T-103: In-memory calibration: masters from uploads or uploaded masters, CFA-aware

## Goal
Lights can be calibrated in memory with the response's own calibration frames for photometry, and the result says exactly what was applied.

## Background
Design: `docs/design/photometry.md` decision 2; calibration matching from `docs/design/frame-analysis.md` §3.4. Calibrated frames are never stored or delivered. No real observation files in the repository (CLAUDE.md rule 7): fixtures are synthetic, generated in tests.

## Scope
1. Build master bias, dark (scaled by exposure when bias exists), flat (normalized; dark-flat or bias subtracted) with median combination and sigma clipping, streaming within memory limits; or use uploaded masters.
2. Apply to lights per matching group; CFA-aware (per-channel flats).
3. Record what was applied per frame (and what was missing).
4. Tests: synthetic sets with known bias, dark current and vignetting recover flat sky within tolerance; missing pieces reported.

## Out of scope
- Photometry (T-104).

## Acceptance criteria
- [x] Scope 1–4.
- [x] `tools/ci.sh` passes.

## Verify
```bash
tools/check.sh --area analysis
tools/ci.sh
```

## Follow-ups
- T-104: wire `Calibrator` into the photometry state with a loader that fetches each calibration file from S3 (the analyze task's streaming), and put the per-frame calibration record into the photometry rows' schema (`shared/responses`); the record's shape is documented in `calibration.py`.
- Uploaded master darks: whether they include the bias is decided by a median heuristic (below half the master bias's median → bias-subtracted). If observers' masters turn out to be ambiguous, an uploader option ("bias subtracted") would make it explicit.
- Scalable darks use only the longest-exposure cluster; with darks on both sides of the lights' exposure, a closest-exposure choice or interpolation could be considered once real data shows a need (amp glow).

## Progress log

### 2026-12-10
- An earlier run of this ticket had left no changes on the branch; started from the ticket.
- Depends: T-099 is `done`.
- `analysis/frame_analysis/calibration.py` (new): in-memory calibration for photometry (design `photometry.md` decision 2).
  - Matching reuses completeness (§3.4): `quality.py` was refactored with no change in behaviour. `science_groups(rows)` is extracted from `completeness`. `_darks`, `_flats` and `_flat_calibration` become `match_darks`, `match_flats` and `match_flat_calibration`, which also return the frames they matched. The existing quality tests pass unchanged.
  - Masters are built for bias, dark-flat, dark and flat by a per-pixel sigma-clipped median (3σ about the median with σ from the MAD, up to 3 passes, no clipping below 3 frames). Building streams: each input is loaded once and written to the scratch directory as float32 `.npy`, then combined in row strips through memory maps under a memory budget (1 GiB default). A scratch-space cap (20 GiB) keeps an evenly spaced subset, which the record reports.
  - Darks are subtracted as is when matched. When `scalable`, the longest-exposure darks are used and the dark current is scaled by t_light/t_dark with the bias.
  - Flats have the dark-flat (else the bias) subtracted and are normalized per channel: each CFA 2×2 sub-lattice and each RGB plane by its own median, so the colour balance is kept. Flat pixels below 5 % of the median give NaN.
  - Uploaded masters are used in preference to building one. A master flat is taken as already calibrated. A master dark is detected as bias-subtracted when its median is below half the master bias's. Normalized (0–1) masters are rescaled to the lights' ADU.
  - `Calibrator(rows, load).calibrate(row, frame)` returns float32 pixels and a record: bias, dark and flat each with applied, source (built or uploaded), frames used and available, and how (match, scale, normalization, calibratedWith, masked pixels). It also gives `missing` (bias/dark/flat/flat-calibration), `complete`, `rescaled` and notes, including completeness's messages.
  - A light outside a calibration group, or one whose calibration files can't be read, is returned uncalibrated with the reason. Nothing is written to S3 or the table, and calibrated frames are never stored.
- `analysis/test/test_calibration.py` (14 tests) uses a synthetic sensor: bias with a fixed row pattern, dark current with hot pixels, vignetting (corners 0.7) × 2 % pixel response, and CFA gains, with shot and read noise.
  - Covered cases: matched darks with bias and flats; darks scaled from 300 s to 120 s; flats calibrated with dark-flats; an RGGB mosaic with per-channel flats (colour balance kept); uploaded masters (bias-subtracted dark detected, normalized flat); a normalized master bias rescaled.
  - In each case every 16×16 block median is within 1 % of the channel median, while the raw frame is not, and hot pixels are removed to within their shot noise.
  - Missing pieces are reported in four combinations: nothing, bias only, flats without calibration, and darks of another exposure without a bias. Also tested: a frame outside any group, unreadable calibration files, sigma clipping (a cosmic ray rejected, a hot pixel kept), identical results with a three-row strip budget, and the scratch-space subset.
- `analysis/README.md`: the module table lists `calibration`.
- Verification: `tools/check.sh --area analysis` passed (secrets, analysis venv, analysis tests 185, python-security, analysis smoke), and `tools/ci.sh` printed CI OK.
- Deviations: none. The per-frame record is not yet in the shared JSON schema; T-104 adds it with the photometry rows (Follow-ups).
