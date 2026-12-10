---
id: T-075
title: Observer UI: new response, license step, uploaders, review, submit, my responses
milestone: M10 Request responses
status: done
depends: [T-072, T-073, T-066]
size: L
model: sonnet
human_input: none
---
# T-075: Observer UI: new response, license step, uploaders, review, submit, my responses

## Goal
From a commitment, an observer creates a response, reads and accepts the license, uploads either one zip or organized frames with resumable uploads, reviews inspection warnings, submits, and talks with the researcher.

## Background
Design: `docs/design/request-responses.md` §1 (flow), §3 (categories), §4 (uploads), §6 (warnings), §9.1 (license shown in full). UI rules: `docs/design/ui.md` and `site/src/ui` primitives. Uppy packages need the T-053 license check (expected MIT); record their licenses in the progress log.

## Scope
1. **New response** from My commitments (T-066): night/window, mode (zip or frames, with a one-line explanation of each).
2. **License step:** full text from `shared/legal/observationLicense.ts`, the grantees (researcher name, institution), the credit policy, and a prominent note that file headers may contain your exact location and name (decision 3); the analysis credit line ("Your submission will be analyzed with ASTAP (Han Kleijn, hnsky.org) using star data from ESA/Gaia/DPAC (Gaia DR3); files are converted with Siril (siril.org) and FFmpeg (ffmpeg.org) where needed", `docs/design/frame-analysis.md` §7); accept records the version.
3. **Zip uploader:** one file, multipart via Uppy with our endpoints, progress, pause/resume, resume after reload (upload id kept in memory and re-listed from the API; nothing in browser storage).
4. **Frames uploader:** sections Science (target + filter groups), Bias, Darks, Flats, Dark-flats, Other; drop files into a group; group names suggested from headers where available (read the first block in the browser with the T-070 reader); per-file progress; delete before submit.
5. **Review:** totals vs quotas, inspection warnings per file (header/category mismatch, filter, exposure, date, **location or name in header**), blocking items explained; note and external links; **Submit** with a confirmation that the license becomes irrevocable.
6. **My responses** list and response page (status, files, comments thread).
7. Tests: flow gating (no upload before license), mode switch confirmation, warnings rendered, submit disabled with blockers, comments post/delete.

## Out of scope
- Researcher views (T-076).

## Acceptance criteria
- [x] Scope 1–7; new dependencies pass the license check.
- [x] `npm --prefix site run lint:css` passes.
- [x] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix site test
tools/ci.sh
```

## Follow-ups
- Uppy's Dashboard UI (`@uppy/dashboard`) was not used: the screens are built from `site/src/ui` primitives around headless `@uppy/core` + `@uppy/aws-s3`. Nothing to do unless the design wants the Dashboard.
- The review shows the per-response quota only; the API doesn't return the observer's 1 TB usage. A later ticket could expose `usedBytes`.
- The hidden file inputs of "Add files…" and "Choose file to continue" are keyboard-reachable only through their buttons / label; a real-browser keyboard check belongs in T-078.
- Help articles for the response flow (T-092 area) and the researcher views (T-076).

## Progress log

### 2026-12-10 (Sonnet)
The earlier interrupted run left no changes (clean worktree), so the ticket was done from scratch.
- Added `site/src/responses/`: `NewResponseDialog` (night/window and mode with one-line explanations; opened from My commitments, behind the `my-responses` nav entry so the `responses` flag gates it), `LicenseStep` (full text from `shared/legal/observationLicense.ts`, header-location/name notice, credit policy, grantees, the ASTAP/Gaia/Siril/FFmpeg credit line; accept records the version; the uploader isn't rendered before it), `Uploaders` (zip; frames sections Science/Bias/Darks/Flats/Dark-flats/Other with groups suggested from headers via the T-070 `inspectFile` on the first block read in the browser; per-file progress, pause/resume (multipart), retry, cancel, delete before submit; unfinished uploads re-listed from the API after a reload and continued by choosing the same file again; nothing in browser storage), `uploader.ts` (headless Uppy `@uppy/core` 4.5.3 + `@uppy/aws-s3` 4.3.2 driven by our endpoints; 64 MiB parts, 4 at a time), `Review` (totals vs the 200 GB quota, warnings per file incl. location/name in header, blockers, Submit with irrevocability confirmation), `NoteForm` (note and links), `ResponsePage` (/responses/:id: mode switch with delete-files confirmation, delete response, submitted view with files and warnings), `Comments` (post/delete, text only), `MyResponsesPage` (/responses).
- Routes `/responses`, `/responses/:id` and nav item `my-responses` (flag `responses`, permission `observer`); beacon routes and `api/src/lib/usage-pages.ts` updated together.
- Dependencies (npm, all MIT; `licenses` step passes): `@uppy/core` 4.5.3, `@uppy/aws-s3` 4.3.2, and their `@uppy/utils` 6.2.2, `@uppy/companion-client` 4.5.2, `@uppy/store-default` 4.3.2 (plus transitive packages, all accepted by the check). Uppy 6 was rejected: its aws-s3 plugin signs every S3 request itself (no callbacks for our server-created multipart uploads).
- Tests: `site/src/responses/responses.test.tsx` (19): license gating, accept/stale version, mode switch confirmation, warnings, submit disabled with blockers and confirmation, comments post/delete (incl. text not HTML, 15-minute window), My responses, new response, S3 callbacks, nav, axe.
- Verification: `npm --prefix site test` 434 passed; `npm --prefix site run lint:css` ok; `tools/ci.sh` CI OK.
- Not verified against real S3 (no AWS): the Uppy-to-S3 transfer itself; the callbacks are tested with a stubbed API. T-078 should upload one small file and one multi-part file.
