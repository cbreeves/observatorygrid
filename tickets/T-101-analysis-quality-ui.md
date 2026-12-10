---
id: T-101
title: UI: quality flags, calibration completeness and request-fit report
milestone: M11 Frame analysis
status: done
depends: [T-100, T-084]
size: M
model: sonnet
human_input: none
---
# T-101: UI: quality flags, calibration completeness and request-fit report

## Goal
Observer and researcher see quality flags in the results table, a calibration panel and the request-fit checklist.

## Background
Design: `docs/design/frame-analysis.md` §3.3–§3.5, §7. UI: `docs/design/ui.md`; keyboard rules `docs/design/help.md` §5.

## Scope
1. Flag badges and a filter ("hide flagged frames") in the results table; master/stacked and CFA markers.
2. Calibration panel per science group with fixes.
3. Request-fit checklist with coverage bars per window and the gaps listed in text too.
4. Tests: rendering, filter, accessible text for the coverage bars, tab order.

## Out of scope
- Light curves (T-105).

## Acceptance criteria
- [x] Scope 1–4.
- [x] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix site test
tools/ci.sh
```

## Follow-ups
-

## Progress log

- 2026-12-10: Flag badges per frame, "Hide flagged frames" filter (per tab, shows the count), Master/Stacked and CFA
  markers beside file names (`analysisTable.ts` `markersOf`); `QualityPanels.tsx`: calibration panel per science
  group (status badges, fixes) from `summary.calibration.completeness`, and the request-fit checklist from
  `analysis.report` (checks, coverage per window with a decorative bar plus the same numbers and gaps in text,
  integration, header findings). Wired into both response pages; `types.ts` gains `analysis.report`.
  Tests: `site/src/responses/quality.test.tsx` (5: rendering, filter, calibration, coverage text, tab order, axe).
  Verification: `npm --prefix site test` 488 pass; `tools/ci.sh` CI OK. No deviations.
