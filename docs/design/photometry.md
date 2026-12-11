# Photometry and light curves

Status: **approved plan** (2026-12-09); the comparison-star source is decided by spike T-102. Tickets T-102–T-107. Builds on `docs/design/frame-analysis.md` (readers, solving, quality flags, calibration completeness, the analysis task and state machine).

## 1. Goal

For requests whose science is a **time series** (exoplanet transits, variable stars, and Custom requests that ask for it), the analysis also measures the target's brightness in every usable frame against comparison stars and attaches a **light curve** that both observer and researcher see, with exports.

## 2. Decisions (2026-12-09)

1. **Runs after per-frame analysis, before archiving**, as a third state (`photometry`) in the response's execution, only for science cases `transit`, `variable` or a Custom request with a `photometry` flag. Results are written live like analysis rows.
   **Implementation (T-104):** the API sets `photometryCase` at submit and passes `photometry: true` in the execution input; a `Choice` after the analysis runs the `photometry` task (Spot, then on-demand), and any failure marks `photometryStatus = failed` and continues to the archive. The task is idempotent: a retry measures again and overwrites the same keys; an already finished photometry for the current run is not repeated.
2. **Calibration in memory only.** Lights are calibrated with masters built from the response's bias, darks and flats (or the uploaded masters) for photometry; calibrated frames are never stored or delivered. Missing calibration is allowed and flagged (from `frame-analysis.md` §3.4); results say what was applied.
3. **Differential photometry first.** An automatically chosen ensemble of comparison stars gives relative flux with no catalog. **Standardized magnitudes** come only when a comparison-star source is available for the field (spike T-102: AAVSO VSP comparison sequences and/or Gaia DR3 magnitudes, each with a recorded license and credit). The analysis network has no internet: catalog data is fetched outside it (e.g. by the API when a request is published) and stored with the request.
   **Spike outcome (T-102, 2026-12-10): AAVSO VSP is accepted provisionally; Gaia DR3 magnitudes are not used.** AAVSO publishes no terms of use for VSP (`https://www.aavso.org/terms-use` answers 404), and its Data Usage Guidelines (2025-10-01) offer "free access" and ask only for acknowledgement. The human accepted VSP on 2026-12-10 for the uses below (server-side queries, storage with the request, display, CSV and AAVSO Extended File Format export by the observer), with a VSP credit line and the APASS acknowledgement. The acceptance is **provisional**: AAVSO has been asked in writing, T-119 records the answer, and VSP goes back to `usable: false` (or its use is adapted) if AAVSO objects or sets conditions. AAVSO's answer must be recorded before ObservatoryGrid charges for anything. Gaia DR3 is CC BY-NC 3.0 IGO and admitted only as ASTAP's star database and the test extract; the human did not extend that to comparison stars. Quotations and conditions are in `analysis/THIRD-PARTY.md` ("Comparison-star sources"). The access path below is wired into the requests API (T-128): on publish and on an edit while published, and in the daily sweep. Wherever VSP has no sequence (or none has been fetched yet), photometry is differential only.
   - **Access path (AAVSO VSP):** `api/src/lib/comparison-stars.ts`. When a request whose science case needs photometry (`transit`, `variable`; `shared/photometry/comparison-sources.ts`) is published, or edited while published, the requests Lambda (outside the VPC) calls `https://apps.aavso.org/vsp/api/chart/` once per target. Each call sends only the position, a 60′ field and a magnitude limit 2 mag below the target's faintest magnitude (default 15, bounded 9–17). It spends at most 5 s per publish or edit and 4 s per call. It stores at most 100 stars per target as `COMP#<targetIndex>` items (`source`, `state` ok/none/failed, `target`, `query`, `chartId`, `stars`, `fetchedAt`, `attempts`) under the request's `REQ#<id>` key. Items for removed targets, moved targets or a science case without photometry are deleted. The daily expiry sweep fills in what the time budget left out, retries failures up to 5 times, and refreshes sequences older than 30 days. A failure never blocks publishing.
   - **Analysis side:** the analysis task reads `COMP#` items with a `Query` on the request's key (its role gets `dynamodb:Query` on `RequestsTable` limited to `REQ#*`, T-104). It uses only items that are `ok` and whose `target` still matches (`usableComparisons`); otherwise it falls back to differential photometry.
   - **IAM and network:** the requests role already allows Get/Query/Put/Update/Delete on `REQ#*` items only, so nothing widens. Lambda functions outside a VPC have no network-level egress control. The module is therefore the only outbound path: one fixed origin, redirects refused, bounded time and response size. Nothing about the request or its owner leaves except the position and limits. Restricting egress at the network layer would need a VPC, a NAT gateway and a firewall, out of proportion for one public catalog.
   - **Erasure:** the items live under `REQ#<id>`, so deleting a draft or erasing an account removes them with the request.
4. **Times are header-derived** (decision 1 of `frame-analysis.md`): mid-exposure = `DATE-OBS` + exposure/2 (or ADV/SER timestamps), labelled as such, converted to **BJD_TDB** with astropy using the target's coordinates and the site location **rounded to 1°** (error under 0.4 ms). Airmass uses the same rounded location.
   **Implementation (T-104):** times from `DATE-OBS` + `EXPTIME`/2 (`date-obs-mid-exposure`, or `date-obs-no-exposure` when no exposure is known), SER trailer ticks (`ser-trailer`) or ADV UTC stamps (`adv-utc`); astropy's `light_travel_time` with its builtin ephemeris and IERS tables never downloaded (the task has no internet); airmass by Pickering (2002). Without a site region the geocentre is used and airmass is empty.
5. **No model fitting** (transit depth, period, mid-time) in this plan; researchers fit. Exports carry everything needed.

## 3. Method

- **Target position:** from the request's target via our plate solution; moving targets are out of scope.
- **Apertures:** circular, radius from the frame's measured FWHM (several radii, 1.0–3.0 × FWHM, the one with the lowest out-of-transit / ensemble scatter chosen per response), background from an annulus with sigma clipping. Written with numpy (`analysis/frame_analysis/photometry.py`, T-104): photutils needs scipy, whose wheels bundle LGPL libquadmath (CLAUDE.md rule 1).
- **Ensemble:** stars within ±2 mag of the target, unsaturated (below 80 % of the measured saturation level in every frame), not near the edge or a neighbour, iteratively rejecting stars whose relative light curve is variable; at least 3, at most 20. Catalog-known variables are excluded when a source exists (AAVSO VSP once its access path is wired in, T-102; otherwise the ensemble is chosen from the image alone).
- **Per frame:** time (UTC, BJD_TDB), exposure, airmass, target flux and error (CCD equation with measured gain when a header gain exists, else Poisson-plus-background estimate, labelled), ensemble flux, relative flux and differential magnitude with errors, FWHM, background, sky-limited flag, peak ADU (saturation check), quality flags from `frame-analysis.md` §3.3 (flagged frames kept but marked excluded).
- **CFA data:** photometry on the green channel (or the 2×2 superpixel), stated in the output.
- **Summary:** points used/excluded, RMS of the relative light curve, median cadence, coverage of each request window, comparison stars used (positions, magnitudes when known).

## 4. Outputs and UI

- Rows `PHOT#<responseId>#<series:02>#<n:06>` (a file can hold many frames, and a response several series: one per target, filter, frame size and colour layout; `n` in time order), each carrying the analysis `run` it belongs to; and a summary on the response (`photometryStatus` running/done/failed/none, `photometryRun`, `photometryProgress`, `photometrySummary`). Types: `shared/photometry/results.ts`. Files `photometry.csv`, `photometry.json`, `comparison-stars.csv` in the archive (written only when the photometry of the current run finished).
- **API:** `GET /api/responses/{id}/photometry` (both parties, the analysis rows' rules): the current run's rows (1000 a page, cursor), status, progress, summary, credit lines and each series's coverage of the request's windows. The response view carries `photometry` (case, status, times, progress, summary).
- **Exports:** CSV (all columns), and **AAVSO Extended File Format** for variable-star requests (the observer submits it to AAVSO themselves; their AAVSO code from the profile). Not submitted on anyone's behalf. The file is made in the observer's browser by `aavsoExtended()` (`shared/photometry/results.ts`) from the rows and the observer's own profile, so the responses API never reads profiles (its role has no access to the profile table, and none is added); ensemble comparison (`CNAME=ENSEMBLE`), standardized magnitudes only (`MTYPE=STD`, `TRANS=NO`), JD UTC mid-exposure.
- **Light-curve view** for both parties: relative flux (or magnitude) vs BJD_TDB with error bars, excluded points greyed, request windows shaded, ensemble check-star curve below; uPlot (MIT, already used); a data table as the accessible alternative; keyboard-reachable controls (`help.md` §5).
- Credits: comparison-star sources' credit lines beneath the plot, from `comparisonCredits()` in `shared/photometry/comparison-sources.ts` (shown only for sources whose magnitudes were used; for AAVSO VSP, a VSP line and the APASS acknowledgement).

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
