---
id: T-099
title: Quality flags and calibration completeness
milestone: M11 Frame analysis
status: done
depends: [T-098]
size: M
model: opus
human_input: none
---
# T-099: Quality flags and calibration completeness

## Goal
Each frame carries quality flags (clouds, trails, tracking, focus, duplicates) and each response says whether its calibration frames fit its lights.

## Background
Design: `docs/design/frame-analysis.md` §3.3 (flags), §3.4 (completeness). No real observation files in the repository (CLAUDE.md rule 7): fixtures are synthetic, generated in tests.

## Scope
1. Per-frame flags with documented thresholds: transparency drop, trails (Hough on the star-masked, background-subtracted image), elongation and its direction, drift between consecutive solved frames, focus vs the set's best, duplicates (SHA-256 while streaming, or identical statistics).
2. Set-level calibration completeness per science group (§3.4), with "what would fix it" sentences.
3. Rows and summary carry flags and completeness; schema version bumped in `shared/responses/analysis.ts`.
4. Tests on synthetic sets: a cloudy frame, a trail, elongated stars, drift, a duplicate, missing flats for one filter, darks at the wrong temperature.

## Out of scope
- Request comparison (T-100).

## Acceptance criteria
- [x] Scope 1–4.
- [x] `tools/ci.sh` passes.

## Verify
```bash
tools/check.sh --area analysis
tools/ci.sh
```

## Follow-ups
- Pipeline (T-082): the flags and completeness need the whole set, so after the last row is written the task must
  run `quality.apply(rows)`, rewrite the rows (they gain `quality` and flags) and then `summary.summarize`.
  Rows written live carry `quality: null` until then.
- Trails in extremely crowded fields (over half the frame under star masks) can be missed: the verifier needs half
  of a stretch outside the masks. Revisit with real globular-cluster frames once there are some (with permission).
- Videos and stacked lights are left out of the relative checks (clouds, focus, drift) and of completeness; a
  per-frame check inside a video (e.g. clouds during an occultation) would be its own ticket.
- `docs/design/frame-analysis.md` §3.3–3.4 could point at `quality.py`/`trails.py` for the thresholds.

## Progress log

### 2026-12-10 — done
The interrupted earlier run had left no changes on the branch; the work was done from the start.
- **Schema v3** (`shared/responses/analysis.ts`, copy regenerated in `analysis/frame_analysis/analysis.schema.json`):
  `QUALITY_FLAGS` (`clouds`, `trail`, `elongated`, `drift`, `focus`, `duplicate`) added to `ROW_FLAGS`; row
  `quality` section (star count / bright-star flux / background ratios to the set, FWHM ÷ the set's best, drift
  from the previous solved frame, `duplicateOf`); `science.brightStarFlux`, `science.elongationAngleDeg`,
  `science.trails`; header hints `sensorTemperatureC` (CCD-TEMP, else SET-TEMP) and `binning`
  (XBINNING×YBINNING); summary `calibration.completeness` (per science group: darks, flats, flat calibration,
  each `matched`/`scalable`/`not-needed`/`mismatched`/`missing`/`unknown` with a message, and `fixes` sentences)
  and `flagged` counts. CSV columns extended. Schema test covers the new types in both directions.
- **`analysis/frame_analysis/trails.py`**: numpy Hough transform on the block-averaged (≤ 1024 px), background-
  subtracted, star-masked image; candidates verified by walking the line (length ≥ 20 % of the shorter side, fill,
  star masks bridge gaps, narrowness rejects nebulae); lines within 2° of rows/columns ignored (sensor defects).
- **`stats.py`**: star major-axis angle; `elongation_angle` (only when the median eccentricity ≥ 0.3 and the
  doubled-angle coherence ≥ 0.5); bright-star flux = median of the 20 brightest unsaturated stars. Deviation from
  "median star flux" in the design: under cloud the faint stars drop out, so a median over all detected stars
  rises; the brightest stars track transparency (found while testing).
- **`quality.py`**: `apply(rows)` (set = single science frames of the same target, filter, exposure and size;
  thresholds as named constants in the module docstring: clouds flux ≤ 0.7 and count ≤ 0.8 of the set's medians
  with the background not below its median, ≥ 3 frames; elongated eccentricity > 0.6; drift > 5 % of the shorter
  FOV side between consecutive solved frames of a target in DATE-OBS order; focus FWHM ≥ 1.5 × the set's best;
  duplicates by SHA-256 (+ part) or identical size and pixel statistics) and `completeness(rows)` (§3.4:
  exposure ±1 %, temperature ±2 °C, binning, measured size, RGB vs not; darks or bias + darks to scale; flats for
  the filter; dark-flats or bias for single flats; masters count). `summary.summarize` includes both.
- Tests: `analysis/test/test_quality.py` (16 tests, synthetic): a cloudy frame, a trail (also faint, two in a busy
  field, a binned 3000×2000 frame), column/row defects and a nebula not trails, elongated stars with direction,
  drift (and capture-time order), duplicates (same bytes, same pixels), defocus, missing flats for one filter,
  darks at the wrong temperature, darks to scale with a bias, masters, wrong size, unknown exposure, grouping by
  exposure and temperature; header-hint parsing. `test_analyze.py` updated for the new hint keys and version 3
  (an expected shape change, not a loosening).
- README module table updated.

Verification: `tools/check.sh --area analysis` → OK (150 analysis tests, smoke OK); `tools/ci.sh` → CI OK (api
tests, typecheck, site, cfn-lint, python tests 181, analysis tests 150, iac-security, python-security,
licenses). No new dependencies.
