---
id: T-104
title: Photometry engine and state: apertures, ensemble, BJD_TDB, rows, files, AAVSO export, API
milestone: M13 Photometry
status: todo
depends: [T-103, T-102, T-100]
size: L
model: opus
human_input: none
---
# T-104: Photometry engine and state: apertures, ensemble, BJD_TDB, rows, files, AAVSO export, API

## Goal
Time-series responses get a differential light curve (and standardized magnitudes when comparison data exists), stored live and exported.

## Background
Design: `docs/design/photometry.md` §2–§4. Times are header-derived and labelled; BJD_TDB and airmass use the site location rounded to 1° (never the exact location). No real observation files in the repository (CLAUDE.md rule 7): fixtures are synthetic, generated in tests.

## Scope
1. Third state `photometry` in the state machine (T-081's template, and T-082's task entrypoints), only for the science cases in decision 1; between analysis and archive; idempotent on retry.
2. Aperture photometry (photutils), radius selection, annulus background, ensemble selection and variable rejection, CFA handling, errors, saturation checks, quality-flag exclusions.
3. Times (mid-exposure, ADV/SER timestamps when present) → BJD_TDB and airmass (astropy).
4. Rows `PHOT#…`, summary, `photometry.csv`/`.json`/`comparison-stars.csv` into the archive; AAVSO Extended File Format export for variable-star requests (observer code from the profile); `GET /api/responses/{id}/photometry` for both parties.
5. Tests: a synthetic transit (known depth and timing) recovered within tolerance; a synthetic variable star's magnitudes vs known comparison magnitudes; BJD conversion against astropy reference values; export format validated against the AAVSO specification's example.

## Out of scope
- UI (T-105); model fitting.

## Acceptance criteria
- [ ] Scope 1–5.
- [ ] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test
tools/check.sh --area analysis
tools/ci.sh
```

## Follow-ups
-

## Progress log
