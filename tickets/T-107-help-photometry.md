---
id: T-107
title: Help: photometry and light curves
milestone: M13 Photometry
status: done
depends: [T-105, T-087]
size: M
model: sonnet
human_input: none
---
# T-107: Help: photometry and light curves

## Goal
The light-curve view and exports explain themselves with tips and an article, and have tested tab order.

## Background
Help design: `docs/design/help.md` (§3–§5). Feature design: `docs/design/photometry.md`. Articles carry the feature's flag and permission in `access`.

## Scope
1. Article: Reading a light curve (differential photometry, ensemble, apertures, BJD_TDB, airmass, what was calibrated, exports, AAVSO submission is yours). Glossary and tips: differential photometry, comparison/check star, aperture, annulus, BJD_TDB, airmass, relative flux.
2. `routes` for the response page's light-curve section.
3. `expectTabOrder` and `expectNoAxeViolations` on the view.
4. Tests: hidden without access; tip keys exist.

## Out of scope
- Changing the feature.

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

- 2026-12-10: Resumed an interrupted run. Added article `reading-a-light-curve` (route `/responses/:id`, analysis access), nine glossary tips (light curve, differential photometry, comparison/check star, aperture, annulus, BJD_TDB, relative flux, airmass) shown on `PhotometryResults`, `photometry-help.test.tsx` (hidden without access, tips exist/anchors valid), and updated the light-curve tab-order test (axe check kept). Adjusted route-order expectations in analysis-help/responses-help tests for the new article. `npm --prefix site test` 515 passed; `tools/ci.sh` CI OK.
