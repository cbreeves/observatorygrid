---
id: T-097
title: Help: reading the analysis
milestone: M12 Help and keyboard
status: done
depends: [T-084, T-101, T-087]
size: M
model: sonnet
human_input: none
---
# T-097: Help: reading the analysis

## Goal
The the results table screens explain themselves with tips and articles, and have tested tab order.

## Background
Help design: `docs/design/help.md` (§3 tips, §4 articles and access, §5 keyboard). Feature design: `docs/design/frame-analysis.md`. Articles carry the feature's flag and permission in `access`, so they stay hidden while the feature is dark.

## Scope
1. Articles: Reading the analysis (each column per frame type, summary, "not solved" reasons, header mismatches), Plate solving (how hints are used; credit to ASTAP and ESA/Gaia/DPAC), Archiving. Glossary and tips: FWHM, HFR, eccentricity, SNR, background, plate solution, field center, rotation, hot pixel, vignetting.
2. `routes` on each article for the results table.
3. Tab order and axe: `expectTabOrder` and `expectNoAxeViolations` on each of those screens' main states; fix order where needed.
4. Tests: articles hidden without the feature's flag or permission; tip keys exist.

## Out of scope
- Changing the feature's behaviour (record as follow-ups).

## Acceptance criteria
- [x] Scope 1–4.
- [x] `npm --prefix site run lint:css` passes.
- [x] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix site test
npm --prefix site run lint:css
tools/ci.sh
```

## Follow-ups
- The three articles use the access `responses` flag + `authenticated` (Access can't express "observer or requests:create"); an OR rule would let them be limited to the two parties.
- The results table headings carry no tips (they are sort buttons; tips there would add a tab stop per column). Terms sit in a line above each tab instead.
- Human review of the three new articles (CC BY 4.0 original text) before the `help` flag goes on, as for the other help tickets.

## Progress log

### 2026-12-10
- Resumed an interrupted run: the worktree held no changes, so started from the ticket.
- Added articles `reading-the-analysis` (columns per frame type, summary, status, "not solved" reasons, flags and header mismatches, calibration completeness, request fit), `plate-solving` (hints, result, ASTAP and ESA/Gaia/DPAC credit) and `archiving`, area "Reading the analysis", `routes: ['/responses/:id']`, access `responses` flag + signed in.
- Glossary: fwhm, hfr, eccentricity, snr, background, plate-solution, field-center, rotation, hot-pixel, vignetting, analysis-results, calibration-completeness, request-fit. Tips: on the Analysis, Calibration completeness and request-fit titles, and a "Terms" line above the science, dark, dark-flat and flat tabs.
- Tests: new `help/analysis-help.test.tsx` (hidden without the responses or help flag or when signed out, routes, search, content, tip keys exist and are shown); `responses-help.test.tsx` route expectations extended by the new articles; the `quality.test.tsx` tab-order test now uses `expectTabOrder` and axe over the whole results section (tab order: tip, tabs, term tips, filter, sort buttons, calibration and fit tips, Export CSV).
- Verify: `npm --prefix site test` 497 passed; `npm --prefix site run lint:css` clean; `tools/ci.sh` CI OK.
- Deviation: the extended expectations in `responses-help.test.tsx` and the rewritten tab-order test follow the intended new tips and articles; no checks were loosened.
