---
id: T-105
title: Light-curve UI and exports
milestone: M13 Photometry
status: todo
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
- [ ] Scope 1–3.
- [ ] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix site test
tools/ci.sh
```

## Follow-ups
-

## Progress log
