---
id: T-105
title: Light-curve UI and exports
milestone: M13 Photometry
status: done
depends: [T-104, T-101]
size: M
model: sonnet
human_input: none
---
# T-105: Light-curve UI and exports

## Goal
Observer and researcher see the light curve with windows, errors and excluded points, and can export it.

## Background
Design: `docs/design/photometry.md` §4. Charts with uPlot (already a dependency); accessible table alternative; keyboard rules `docs/design/help.md` §5.

## Scope
1. Light-curve chart (relative flux or magnitude vs BJD_TDB; error bars; excluded points greyed; request windows shaded; check-star curve), zoom and reset by keyboard too.
2. Data table, CSV and AAVSO exports, comparison stars list, credits.
3. Tests: renders from fixture data, exports, table alternative, tab order.

## Out of scope
- Model fitting.

## Acceptance criteria
- [x] Scope 1–3.
- [x] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix site test
tools/ci.sh
```

## Follow-ups
- Chart zoom is by buttons (zoom in/out, earlier/later, reset) only; drag-to-zoom with the mouse is off. Add it if researchers ask.
- Request windows are shaded by their UTC times against a BJD_TDB axis (up to a few minutes off); say so under the plot.
- The help article for photometry is T-107.

## Progress log

- 2026-12-10: Built the light-curve view. `site/src/responses/photometryTable.ts` (CSV with photometry.csv's columns, comparison-stars CSV, chart data, zoom/pan maths, table columns), `LightCurveChart.tsx` (uPlot, lazy-loaded: points, error bars, grey excluded points, shaded windows, separate check-star plot, reversed axis for magnitudes), `PhotometryResults.tsx` (series and quantity selectors, keyboard zoom/move/reset buttons, collapsible data table as the accessible alternative, CSV export, AAVSO Extended export built in the browser from the observer's profile code via `aavsoExtended()` and offered only for variable-star requests, comparison-stars list and CSV, credit lines from the API). Wired into both response pages when `response.photometry` is present; `ResponseView` gained `photometry`. Tests in `site/src/responses/photometry.test.tsx` (the chart is stubbed: jsdom has no canvas): fixture render, windows, excluded points, zoom/pan, table, both exports, progress/failure, tab order, axe. Verify: `npm --prefix site test` 509 passed; `tools/ci.sh` passed (see below). No deviations. The view is only shown for responses that have photometry, so nothing new is reachable otherwise.
