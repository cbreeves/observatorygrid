---
id: T-102
title: Comparison-star sources spike: AAVSO VSP and Gaia DR3 terms, access outside the VPC, storage with the request
milestone: M13 Photometry
status: done
depends: [T-079, T-063]
size: M
model: opus
human_input: none
---
# T-102: Comparison-star sources spike: AAVSO VSP and Gaia DR3 terms, access outside the VPC, storage with the request

## Goal
We know which comparison-star sources we may use, under what terms and credit, and how their data reaches the private analysis task.

## Background
Design: `docs/design/photometry.md` decision 3. The analysis network has no internet; the API Lambdas do. CLAUDE.md rule 1: third-party data needs a recorded license.

## Scope
1. Find and quote the terms of use of the AAVSO Variable Star Plotter (VSP) API and its comparison sequences, and of Gaia DR3 photometry ("open and free to use, provided credit is given to 'ESA/Gaia/DPAC'"); record them in `analysis/THIRD-PARTY.md` and `LICENSING.md`'s third-party section. If a source's terms are unclear or non-commercial, mark it not usable and say why.
2. Design and implement the access path for usable sources: e.g. when a request with a photometry science case is published, the requests API fetches comparison stars for each target (bounded radius and magnitude) and stores them with the request (`RequestsTable` item `COMP#<targetIndex>`), refreshed on edit; the analysis task reads them from DynamoDB. Least-privilege IAM; outbound only to the source host from the Lambda.
3. Tests with stubbed HTTP; credits strings for the UI.
4. Update `docs/design/photometry.md` §2–§4 with the outcome.

## Out of scope
- Photometry itself (T-104).

## Acceptance criteria
- [x] Terms recorded or sources rejected with reasons.
- [x] Access path implemented and tested, or the ticket blocked with the question for the human. (Built and tested, not wired in; AAVSO VSP accepted provisionally by the human on 2026-12-10, wiring is a follow-up.)
- [x] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test
tools/ci.sh
```

## Follow-ups
- Wire `refreshComparisons` into `api/src/handlers/requests.ts` (AAVSO VSP is now `usable: true`): on publish and on edit of a published request (budget `requestBudgetMs`), and in `sweepExpired` (`sweep = true`, budget `sweepBudgetMs`). Add handler tests. Small: no IAM or template change, since the requests role already covers `REQ#*` items. Consider gating the fetch on `usableComparisonSources()` so that setting `usable: false` (T-119) stops it without a code change elsewhere.
- The site does not show `comparisonCredits()` yet; the light-curve view (T-104) does.
- Custom requests have no `photometry` flag yet (design decision 1), so only `exoplanet-transit` and `variable-stars` get comparison stars. The flag belongs with T-104.
- The analysis task's role (T-104) needs `dynamodb:Query` on `RequestsTable` with `LeadingKeys` `REQ#*` to read `COMP#` items.

## Progress log

### 2026-12-10 (Claude, headless)
- The earlier interrupted run had left no changes; started from the ticket.
- **Terms.** A research agent fetched the ESA pages and confirmed the Gaia licence: CC BY-NC 3.0 IGO, and ESA's authorisation is needed before any use with direct or indirect financial gain. Gaia DR3 is admitted only as ASTAP's database and the test extract (rule 1), so it is **rejected** as a comparison source. **AAVSO VSP: terms unclear.** Every aavso.org terms, API-docs and data-usage page answered 403 behind a bot check, so nothing could be quoted. The API answers carry no licence; AAVSO software is "All rights reserved" (search excerpt only); VSP takes some stars from VizieR. No usable source, so VSP is marked not usable. All of this is recorded in `analysis/THIRD-PARTY.md` ("Comparison-star sources") and `LICENSING.md`.
- **Access path, built and tested but not wired in.** `api/src/lib/comparison-stars.ts` handles the VSP query (fixed origin `https://apps.aavso.org`, 60′ field, magnitude limit target+2 bounded 9–17), a bounded fetch (4 s timeout, 512 KiB, redirects refused), parsing, and `COMP#<targetIndex>` items under `REQ#<id>` with refresh on edit, removal of stale items, a time budget, and sweep retries and refresh. It also provides `usableComparisons` for the analysis task. `shared/photometry/comparison-sources.ts` holds the source registry (`usable: false`), the photometry science cases and the UI credit lines (`comparisonCredits`). `api/test/comparison-stars.test.ts` has 23 tests with stubbed HTTP and an in-memory table. Nothing calls the module, so deploying it changes no behaviour. No IAM or template change.
- Design doc `docs/design/photometry.md` §2 decision 3, §3 and §4 updated with the outcome and the access path.
- Verify: `npm --prefix api test` passed (684 tests, 0 failed); `tools/ci.sh` CI OK.
- Deviation: the ticket's quote for Gaia ("open and free to use…") is the older wording. The licence page in force says CC BY-NC 3.0 IGO.
- **Blocked. The human must decide:**
  1. **AAVSO VSP terms.** Read in a browser `https://www.aavso.org/terms-use`, the API documentation `https://aavso.org/apps/api/docs` and the Data Usage Guidelines (Oct 2025, `https://mintaka.aavso.org/sites/default/files/2025-10/Data_Usage_25-10-01.pdf`), or ask aavso@aavso.org in writing. Find out whether we may call the VSP API automatically from our servers, store the sequences with requests, show and export them (CSV, AAVSO extended format), and use them in a service that may later charge fees. Also get the exact credit wording, and what applies to stars VSP takes from VizieR. Record the answer in `analysis/THIRD-PARTY.md`. If it is acceptable, a follow-up ticket wires the module in (see Follow-ups).
  2. **Optionally, Gaia DR3.** Decide whether to extend the 2026-12-09 decision to Gaia magnitudes fetched from the ESA archive (`gea.esac.esa.int`) and stored with requests, on the same non-commercial condition. Without either decision, photometry (T-104) stays differential only, which the design already allows.

### 2026-12-10 — AAVSO Data Usage Guidelines read (interactive session); still blocked
The human supplied https://cdn.aavso.org/archive/sites/default/files/2025-10/Data_Usage_25-10-01.pdf. Its text was extracted and read in full: "AAVSO Data Usage Guidelines", dated 2025-10-01, three pages. What it says:
- "The AAVSO provides free access to a growing collection of data …" and "We request that all users of AAVSO data abide by the guidelines specified below."
- The guidelines are about **publications**: acknowledge observers (co-authorship when the data are critical), use the recommended acknowledgement text and AAS facility keywords, cite formally, and notify aavso@aavso.org of publications.
- The acknowledgement table covers the AID, sunspot, SID, VSX, AVSpec, ExoDB databases, observing campaigns and alerts, and **APASS** ("This research was made possible through the use of the AAVSO Photometric All-Sky Survey (APASS), funded by the Robert Martin Ayers Sciences Fund and NSF AST-1412587"; citation Henden et al., "APASS Data Release 10", AAS 232, 223.06, 2018).

What it doesn't say: nothing about VSP, comparison-star sequences or charts; no licence and no rights statement; nothing about automated or API access, storing, redisplaying or exporting data, or commercial or fee-charging use. So it doesn't answer the questions in the blocker above. Those still need https://www.aavso.org/terms-use (read in a browser) or a written answer from aavso@aavso.org. If they become usable, record the APASS credit above, together with the VSX credit for target identifiers, in `analysis/THIRD-PARTY.md`.

### 2026-12-10 — human decision: AAVSO VSP accepted provisionally (unblocks the run)
https://www.aavso.org/terms-use answers 404 in a browser too, so AAVSO publishes no terms of use for VSP that we can find; the Data Usage Guidelines (above) only ask for acknowledgement and offer "free access". The human decided:
- **AAVSO VSP is accepted for now** as a comparison-star source, on the uses described in `docs/design/photometry.md` §2 decision 3 (server-side queries outside the VPC, storage with the request, display, CSV and AAVSO Extended File Format export by the observer), with the credit lines from the Data Usage Guidelines (the APASS acknowledgement, plus an AAVSO VSP line).
- **Provisional:** the human is asking aavso@aavso.org in writing (2026-12-10) about automated access, storage, export, fees and credit wording; T-119 (human) records the answer and revisits this decision. If AAVSO objects or sets conditions, the source goes back to `usable: false` (or is adapted) before anything depends on it. As for Gaia, **before ObservatoryGrid charges for anything**, AAVSO's answer must be recorded.
- **Gaia DR3 magnitudes stay rejected** as a comparison source (no decision to extend the 2026-12-09 Gaia exception).

The next run:
1. Marks AAVSO VSP `usable: true` in `shared/photometry/comparison-sources.ts`, with the credit lines in `comparisonCredits`, and updates the tests.
2. Records the provisional acceptance, the 404, the guidelines' wording (quoted and dated), the pending request, T-119 and the before-charging condition in `analysis/THIRD-PARTY.md` ("Comparison-star sources"), `LICENSING.md`'s third-party section and `docs/design/photometry.md` §2 decision 3 (replacing "no source is usable yet").
3. Adds one sentence to CLAUDE.md rule 1 after the Gaia exception: AAVSO VSP comparison sequences are accepted provisionally by the human's decision of 2026-12-10 (T-102, T-119; `analysis/THIRD-PARTY.md`), pending AAVSO's written answer, which must be recorded before ObservatoryGrid charges for anything.
4. Leaves the module unwired (wiring stays the Follow-up), runs the Verify commands and `tools/ci.sh`, and marks the ticket done.

### 2026-12-10 — provisional acceptance applied (Claude, headless); done
- Reviewed the branch: the earlier commits hold the access path, tests and the blocked-state documents; no uncommitted work.
- `shared/photometry/comparison-sources.ts`: AAVSO VSP `usable: true`; `credit` became `credits` (two lines: a VSP line in our wording, and the APASS acknowledgement word for word from the Data Usage Guidelines). `comparisonCredits()` flattens them without repeats. Header comment of `api/src/lib/comparison-stars.ts` updated; the module stays unwired (Follow-ups).
- Tests: `api/test/comparison-stars.test.ts` now asserts VSP is the only usable source, Gaia is not one, and the two credit lines (APASS text exact).
- Recorded the provisional acceptance, the 404 on `aavso.org/terms-use`, the guidelines' wording (dated 2025-10-01, quoted), the pending written request to aavso@aavso.org, T-119 and the before-charging condition in `analysis/THIRD-PARTY.md` ("Comparison-star sources"), `LICENSING.md` (third-party section) and `docs/design/photometry.md` §2 decision 3, §3 and §4. Gaia DR3 magnitudes stay rejected (noted in all three).
- CLAUDE.md rule 1: added the sentence on AAVSO VSP's provisional acceptance after the Gaia exception, as the human asked.
- Verify: `npm --prefix api test` 774 tests, 0 failed (after `npm --prefix api ci`: the merged branch had added AWS SDK packages not yet installed in this worktree); `tools/ci.sh` CI OK.
- No deviations from the human's instructions. No IAM or template change.
