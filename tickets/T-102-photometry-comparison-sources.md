---
id: T-102
title: Comparison-star sources spike: AAVSO VSP and Gaia DR3 terms, access outside the VPC, storage with the request
milestone: M13 Photometry
status: blocked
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
- [x] Access path implemented and tested, or the ticket blocked with the question for the human. (Both: built and tested, not wired in; blocked on the questions below.)
- [x] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test
tools/ci.sh
```

## Follow-ups
- Once a source is usable, wire `refreshComparisons` into `api/src/handlers/requests.ts`: on publish and on edit of a published request (budget `requestBudgetMs`), and in `sweepExpired` (`sweep = true`, budget `sweepBudgetMs`). Add handler tests, and set `usable: true` in `shared/photometry/comparison-sources.ts`. Small: no IAM or template change, since the requests role already covers `REQ#*` items.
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
