---
id: T-104
title: Photometry engine and state: apertures, ensemble, BJD_TDB, rows, files, AAVSO export, API
milestone: M13 Photometry
status: done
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
- [x] Scope 1–5.
- [x] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test
tools/check.sh --area analysis
tools/ci.sh
```

## Follow-ups
- T-105: the light-curve UI must offer the AAVSO export by calling `aavsoExtended()` (`shared/photometry/results.ts`) in the browser with the observer's own profile `aavsoCode` (the API deliberately does not read profiles; see the log).
- Request form: a "Photometry" checkbox for Custom requests (the validator and API accept `photometry: true` now; the form does not show it yet).
- Comparison stars for Custom photometry requests: `needsComparisonStars` covers transit and variable only, so Custom photometry is differential only.
- Wire `api/src/lib/comparison-stars.ts` into the requests API (the existing T-102 follow-up): until then no `COMP#` items exist and every light curve is differential (relative flux, no standardized magnitudes, so no AAVSO export).
- The analyze task's summary does not run `quality.apply` before summarizing (the photometry task does run it); noticed only, not checked further.
- Optional colour transformation (TRANS=YES) and per-star catalogue colours: out of this ticket (magnitudes are on the catalogue zero point, `transformed: false`).

## Progress log

### 2026-12-10 — done
**What was done**
- **State machine** (`infrastructure/analysis.yaml`): new `PhotometryTaskDefinition` (command `photometry`, env `REQUESTS_TABLE`). After `NotifyReady` a `NeedsPhotometry` Choice on `$.photometry == true` runs `Photometry` (Spot, retried once) and then `PhotometryOnDemand`. Timeouts and errors go to `MarkPhotometryFailed`, a DynamoDB update conditioned on `photometryStatus = running`. Every path continues to `Archive`, so files are archived either way.
  - The API sets `photometryCase` (transit, variable, custom) at submit and passes `photometry: true` in the execution input, also on re-run. A re-run clears the previous photometry's status, summary and progress.
  - The task is idempotent: rows carry the analysis `run`, a retry overwrites the same keys, and a photometry already finished for the current run is not repeated.
- **Engine** (`analysis/frame_analysis/photometry.py`, numpy only):
  - soft-edged apertures and a sigma-clipped annulus (3.5–6 × FWHM, at least 6 px wide);
  - per-frame registration to the reference (offset voting at 0° and 180° for meridian flips, then a least-squares similarity transform);
  - candidates within ±2 mag, below 80 % of saturation, away from edges and neighbours;
  - ensemble by iterative rejection of the most variable star (2.5 × the median scatter), 3–20 stars, plus a check star;
  - aperture 1.0–3.0 × FWHM, chosen by the lowest point-to-point scatter of the target;
  - CCD-equation errors (header gain, else gain estimated from the sky, else 1 e⁻/ADU; labelled);
  - saturation and quality-flag exclusions (frames kept, marked);
  - CFA measured on the green channel (the 2×2 superpixel when the pattern is unknown), RGB on the green plane;
  - standardized magnitudes on the catalogue zero point from usable `COMP#` items (not colour-transformed).
- **Task** (`photometry_task.py`): series grouped by target, filter, frame size and layout, over science frames and timed SER/ADV videos (at most 2000 frames each). Lights are calibrated in memory (T-103's `Calibrator`). The reference is plate-solved once with ASTAP (`astap.solve_wcs`, a refactor of `solve` that returns the WCS). Each series writes `PHOT#<key>#<series:02>#<n:06>` rows, with live progress and the summary on the response.
- **Times** (`times.py`): mid-exposure from DATE-OBS + EXPTIME/2, SER trailer ticks or ADV UTC stamps, labelled by source. BJD_TDB uses astropy's `light_travel_time` (builtin ephemeris, IERS never downloaded) and airmass Pickering (2002), from the site region rounded again to 1°; without a site, the geocentre and no airmass.
- **Archive**: `photometry.csv`, `photometry.json` and `comparison-stars.csv` beside `analysis.*` (`archive.py` `SIDE_FILES`, `shared/responses/model.ts` `ARCHIVE_OBJECT_NAMES`), only when the current run's photometry finished; CSV cells formula-defused; credit lines included.
- **API**:
  - `GET /api/responses/{id}/photometry`, for both parties with the analysis rows' access rules: the current run's rows (1000 a page, cursor validated against this response), status, progress, summary, credit lines, and each series's coverage of the request's windows;
  - `photometry` in the response view;
  - `shared/photometry/results.ts`: types, row fields, `photometryCaseOf`, `aavsoExtended`, `windowCoverage`;
  - `photometry: true` accepted on Custom requests only (`shared/requests/validate.ts`).
- **IAM**: the TaskRole gets `dynamodb:Query` on RequestsTable limited to `REQ#*` leading keys (`ComparisonStars`; the narrowing the design names in §2 decision 3), and the DynamoDB endpoint policy allows that one action for the TaskRole. `api.yaml` exports the requests table name and ARN and adds the route. `deploy.py` review checks, bootstrap shared routes and `infrastructure/README.md` were updated together. Nothing is widened beyond that.
- **Docs**: `docs/design/photometry.md` (implementation notes, row keys, API, AAVSO export), `docs/design/frame-analysis.md` §6, `analysis/README.md`.

**Tests**
- `analysis/test/test_photometry.py`, 32 tests, synthetic frames only (`test/synth/lightcurve.py`):
  - a 2 % transit (72 frames, mid at 80 min) recovered within 15 % in depth and 3 min in timing, with the scatter consistent with the errors and a cloudy frame flagged and excluded;
  - a variable star's magnitudes within 0.03 mag of the truth against known comparison magnitudes; a variable comparison rejected;
  - BJD_TDB against astropy reference values within 1e-8 d, and the 1° rounding within 0.4 ms;
  - CFA, saturation, nothing to measure, the DynamoDB store and the command line.
- `test_archive.py`: photometry files in the tar and zip modes, only when finished for this run. The side-files assertion was strengthened, not loosened.
- `api/test/responses.test.ts`: the case and execution input at submit, both parties' reads, the run filter, paging, cursors, credits, coverage, third parties, and the re-run.
- `shared/test/photometry-results.test.ts`:
  - the Python row fields and credit lines are the same as the TypeScript ones;
  - the AAVSO export against the specification's example (parameters, 15 fields, `ENSEMBLE`/`na`, refusals);
  - coverage.
- `requests-validate.test.ts`: the photometry flag.
- `tests/python/test_analysis_template.py`: updated for the new statements, task definition and states, plus a new test that photometry runs only when asked and always continues to the archive. Lists were extended, not removed. `test_deploy_bootstrap.py` has the new route.
- Smoke test: `photometry` refuses to start without `REQUEST_ID`; an offline BJD conversion runs inside the image.

**Verification**
- `npm --prefix api test`: 863 pass.
- `tools/check.sh --all` (including `--area analysis`: 257 analysis tests and the docker smoke test): OK.
- `tools/ci.sh`: CI OK.

**Deviations**
1. **No photutils**: it needs scipy, whose wheels bundle LGPL libquadmath (CLAUDE.md rule 1, as in T-080). The aperture photometry is written with numpy.
2. **Row keys**: `PHOT#<responseId>#<series>#<n>` instead of the design's `PHOT#<responseId>#<fileId>`, because one file can hold many frames (cubes, videos, zips) and a response several series. Rows are written per series as each finishes (progress is live per frame), not one by one.
3. **The AAVSO export is a shared function for the browser** (`aavsoExtended`), not an API endpoint. The observer's AAVSO code is in the profile table, which the responses role cannot read; adding that access would widen IAM. T-105 calls it with the observer's own profile (follow-up).
4. **Coverage** of request windows is computed by the API from the rows (windows-mode requests; `null` when the light curve spans more than one page) rather than stored in the summary.
5. Until the comparison-star access path is wired in (T-102's follow-up), there are no `COMP#` items, so photometry is differential only in practice.

