# Photometry and light curves

Status: **approved plan** (2026-12-09); the comparison-star source is decided by spike T-102. Tickets T-102–T-107. Builds on `docs/design/frame-analysis.md` (readers, solving, quality flags, calibration completeness, the analysis task and state machine).

## 1. Goal

For requests whose science is a **time series** (exoplanet transits, variable stars, and Custom requests that ask for it), the analysis also measures the target's brightness in every usable frame against comparison stars and attaches a **light curve** that both observer and researcher see, with exports.

## 2. Decisions (2026-12-09)

1. **Runs after per-frame analysis, before archiving**, as a third state (`photometry`) in the response's execution, only for science cases `transit`, `variable` or a Custom request with a `photometry` flag. Results are written live like analysis rows.
2. **Calibration in memory only.** Lights are calibrated with masters built from the response's bias, darks and flats (or the uploaded masters) for photometry; calibrated frames are never stored or delivered. Missing calibration is allowed and flagged (from `frame-analysis.md` §3.4); results say what was applied.
3. **Differential photometry first.** An automatically chosen ensemble of comparison stars gives relative flux with no catalog. **Standardized magnitudes** come only when a comparison-star source is available for the field (spike T-102: AAVSO VSP comparison sequences and/or Gaia DR3 magnitudes, each with a recorded license and credit). The analysis network has no internet: catalog data is fetched outside it (e.g. by the API when a request is published) and stored with the request.
4. **Times are header-derived** (decision 1 of `frame-analysis.md`): mid-exposure = `DATE-OBS` + exposure/2 (or ADV/SER timestamps), labelled as such, converted to **BJD_TDB** with astropy using the target's coordinates and the site location **rounded to 1°** (error under 0.4 ms). Airmass uses the same rounded location.
5. **No model fitting** (transit depth, period, mid-time) in this plan; researchers fit. Exports carry everything needed.

## 3. Method

- **Target position:** from the request's target via our plate solution; moving targets are out of scope.
- **Apertures:** circular, radius from the frame's measured FWHM (several radii, 1.0–3.0 × FWHM, the one with the lowest out-of-transit / ensemble scatter chosen per response), background from an annulus with sigma clipping (photutils, BSD-3).
- **Ensemble:** stars within ±2 mag of the target, unsaturated (below 80 % of the measured saturation level in every frame), not near the edge or a neighbour, iteratively rejecting stars whose relative light curve is variable; at least 3, at most 20. Catalog-known variables are excluded when a source exists.
- **Per frame:** time (UTC, BJD_TDB), exposure, airmass, target flux and error (CCD equation with measured gain when a header gain exists, else Poisson-plus-background estimate, labelled), ensemble flux, relative flux and differential magnitude with errors, FWHM, background, sky-limited flag, peak ADU (saturation check), quality flags from `frame-analysis.md` §3.3 (flagged frames kept but marked excluded).
- **CFA data:** photometry on the green channel (or the 2×2 superpixel), stated in the output.
- **Summary:** points used/excluded, RMS of the relative light curve, median cadence, coverage of each request window, comparison stars used (positions, magnitudes when known).

## 4. Outputs and UI

- Rows `PHOT#<responseId>#<fileId>` and a summary on the response; files `photometry.csv`, `photometry.json`, `comparison-stars.csv` in the archive.
- **Exports:** CSV (all columns), and **AAVSO Extended File Format** for variable-star requests (the observer submits it to AAVSO themselves; their AAVSO code from the profile). Not submitted on anyone's behalf.
- **Light-curve view** for both parties: relative flux (or magnitude) vs BJD_TDB with error bars, excluded points greyed, request windows shaded, ensemble check-star curve below; uPlot (MIT, already used); a data table as the accessible alternative; keyboard-reachable controls (`help.md` §5).
- Credits: comparison-star sources' credit lines beneath the plot.

## 5. Not in this plan

Transit or period fitting; detrending models; moving-target photometry; PSF photometry; occultation light-curve timing; submission to AAVSO or ExoClock on the observer's behalf.

## 6. Tickets

| # | Title | Depends | Model |
| --- | --- | --- | --- |
| T-102 | Comparison-star sources spike: AAVSO VSP and Gaia DR3 terms, access path outside the VPC, storage with the request | T-079, T-063 | opus |
| T-103 | In-memory calibration: masters from uploads or uploaded masters, CFA-aware, applied to lights | T-099 | opus |
| T-104 | Photometry engine and state: apertures, ensemble, BJD_TDB and airmass, rows, files, AAVSO export, API | T-103, T-102, T-100 | opus |
| T-105 | Light-curve UI and exports | T-104, T-101 | sonnet |
| T-106 | Deploy photometry and check (human) | T-104, T-105, T-085 | — |
| T-107 | Help: photometry and light curves | T-105, T-087 | sonnet |
