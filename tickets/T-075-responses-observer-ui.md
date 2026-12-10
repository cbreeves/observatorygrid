---
id: T-075
title: Observer UI: new response, license step, uploaders, review, submit, my responses
milestone: M10 Request responses
status: todo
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
- [ ] Scope 1–7; new dependencies pass the license check.
- [ ] `npm --prefix site run lint:css` passes.
- [ ] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix site test
tools/ci.sh
```

## Follow-ups
-

## Progress log
