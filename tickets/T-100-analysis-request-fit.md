---
id: T-100
title: Request-fit report and header-consistency checks; API
milestone: M11 Frame analysis
status: done
depends: [T-099, T-082]
size: M
model: opus
human_input: none
---
# T-100: Request-fit report and header-consistency checks; API

## Goal
Each analyzed response has a checklist of how well it meets its request, and header-only facts are checked for consistency.

## Background
Design: `docs/design/frame-analysis.md` §3.3 (header consistency), §3.5 (request-fit report), decision 1. Request evaluators from `shared/requests` (T-062).

## Scope
1. Header-consistency checks (§3.3 last bullet) as flags with reasons.
2. Request-fit report (§3.5): integration per target and filter, window/campaign coverage and gaps, thresholds (FWHM, SNR, limiting magnitude, exposure, timing class), excluded frames; pass/fail/unknown with reasons, reusing the matching checklist's wording style.
3. Stored on the response; `GET /api/responses/{id}` returns it to both parties.
4. Tests: coverage with gaps, threshold pass/fail/unknown, header inconsistencies (exposure vs dark signal, out-of-order times).

## Out of scope
- UI (T-101).

## Acceptance criteria
- [x] Scope 1–4.
- [x] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test
tools/check.sh --area analysis
tools/ci.sh
```

## Follow-ups
- The request model has no FWHM or SNR requirement, so the report gives the measured medians per target and filter
  without a verdict. If researchers need such thresholds, add requirement keys (science-requests.md §5) and checks in
  `shared/responses/fit.ts`.
- `limitingMag` is always `unknown` in the report: the analysis doesn't measure a limiting magnitude yet. Once
  photometry (`docs/design/photometry.md`) gives a zero point, measure it and decide the check.
- Timing classes `pc-ntp` and `pc-gps-pps` can only be `unknown` (or `fail` without times): the files don't record
  how the PC clock was synchronised. A log file upload (e.g. the capture software's NTP log) could decide them.
- The header-consistency findings are on the report (with frame references), not on the rows' `flags`: T-101 should
  map `consistency[].frames` (fileId, entry, part) onto the results table if it wants them per row.
- local-infra has no state machine (T-082), so locally no report is ever computed; a local "analysis ready" trigger
  would let the UI (T-101) be tried end to end.

## Progress log

### 2026-12-10 — done
The interrupted earlier run had left no changes on the branch; the work was done from the start. Dependencies T-099
and T-082 are done.

**Design choice.** The report and the consistency checks are computed in TypeScript, in the API stack's
`AnalysisReadyFunction` (invoked by the state machine once the analysis has finished), not in the Python task: the
request model, its filter synonyms and night period (`shared/responses/checks.ts`) and visibility
(`shared/requests/visibility.ts`) are TypeScript, and the request and night are the API's data. Recorded in
`docs/design/frame-analysis.md` §3.5.

**What was done**
1. `shared/responses/fit.ts` (new; exported from `shared/responses/index.ts`), rules and thresholds in its header:
   - **Header consistency (§3.3)**, `consistency[]` findings `{code, message, count, frames ≤ 20 refs}`:
     `dark-signal` (per size, binning, colour and temperature cluster ±2 °C: bias as 0 s, then darks by EXPTIME; a
     longer exposure clearly darker than a shorter one, tolerance max(2 ADU, 0.2 σ)), `time-outside-night` (lights
     only, against `nightPeriod`; calibration frames are often from other nights), `time-order` (numbered files of one
     sequence whose DATE-OBS go backwards), `time-overlap` (a frame starting before the previous one's exposure ends,
     tolerance max(0.5 s, 1 %)), `video-time-order`, `filter-group` (FILTER header vs the group, only when both are
     recognized filters), and the task's row flags `image-type-mismatch` / `header-wcs-mismatch` collected.
   - **Request fit (§3.5)**: `checks[]` `{key, target, window, strength, outcome, reason}` in the matching
     checklist's wording; `integration[]` per target and filter (frames, usable, excluded, stacked, integration from
     the headers, frames without exposure, median FWHM″ and SNR, filter requested?); `coverage[]` per target and
     period (basis = the target's observable time from the rounded site region via the new
     `observableRuns` export in `shared/requests/visibility.ts`, else the window; covered minutes, share, longest
     continuous stretch, gaps ≤ 20); `excluded` (frames with a quality flag, by flag); overall `outcome` (fail if a
     hard or target/time check fails, unknown if one is unknown; preferred ones don't count). Checks: frames and
     target-in-field per target; night (campaign dates, windows overlapped), asap start; coverage (windows/asap: 90 %
     of the basis; campaign: `minMinutesPerNight` or any frame), `continuous` (`minContinuousMin`), `cadence`
     (interval campaigns); thresholds filters, mono, imageScale and fovMin (plate solutions), limitingMag (unknown:
     not measured), maxExposure (headers), timing, frameRate and video (video timestamps, ADV GPS fix).
2. `AnalysisReadyFunction` (`api/src/handlers/analysis-ready.ts`): reads the response's `ANALYSIS#` rows (Query,
   paged, consistent) and the request, stores `analysisReport` (JSON) conditionally on `analyzed`, every invocation
   (a re-run replaces it); then the email as before. If storing fails the email still goes and the invocation fails
   so the state machine's retry stores it (the claim prevents a second email). Logs: outcomes and error names only.
3. `GET /api/responses/{id}`: `response.analysis.report` (parsed, or null) for both parties; a re-run removes the old
   report until the new one is stored.
4. Template: `AnalysisReadyRole`'s `Responses` statement gains `dynamodb:Query` (same table, `REQ#` leading keys, no
   index); `AnalysisReadyFunction` 512 MB / 50 s (the state's timeout is 60 s). `deploy.py` API review checks and
   `infrastructure/README.md` updated together (rule 6); `tests/python/test_analysis_template.py` asserts the new action.
5. Tests: `shared/test/responses-fit.test.ts` (18: window coverage with a gap and the share failing, continuity,
   excluded frames leaving a gap, observable basis from the region and fallbacks, untimed frames unknown, windows
   overlapped by a date night, campaign minutes/cadence/outside nights, asap start; thresholds pass, fail and unknown;
   preferred not counting; timing/frame rate/video; integration per target and filter; dark signal vs exposure and vs
   bias; out-of-order, overlapping and out-of-night times; video order; filter vs group; caps); 
   `api/test/analysis-ready.test.ts` (+4: stored from paged rows before the email, recomputed on every invocation,
   failure → email then retry, missing request and status changed); `api/test/responses.test.ts` (report returned to
   both parties, unreadable → null, removed on re-run).

**Verification**
- `npm --prefix api test`: 853 pass, 0 fail (`npm --prefix api run typecheck` clean, incl. `../shared`).
- `tools/check.sh --area analysis`: check OK (analysis tests 171, smoke OK).
- `tools/ci.sh`: CI OK (api typecheck/tests 853/bundle, site build/tests/lint, cfn-lint, python tests 225, analysis
  tests 171, iac-security 343 passed 0 failed, python-security, licenses).

**Deviations**
- FWHM and SNR: the request model has no such thresholds; the report gives measured medians without a verdict
  (Follow-ups). Limiting magnitude is always `unknown` (not measured yet).
- `time-outside-night` checks lights only (dark libraries and morning flats are normal).
- Deploying needs the API stack updated (IAM Modify on `AnalysisReadyRole`); that is part of the human's deploy
  ticket (T-085), nothing was run against AWS.

