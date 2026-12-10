---
id: T-103
title: In-memory calibration: masters from uploads or uploaded masters, CFA-aware
milestone: M13 Photometry
status: todo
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
- [ ] Scope 1–4.
- [ ] `tools/ci.sh` passes.

## Verify
```bash
tools/check.sh --area analysis
tools/ci.sh
```

## Follow-ups
-

## Progress log
