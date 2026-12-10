---
id: T-084
title: Results table UI for observer and researcher, with credits
milestone: M11 Frame analysis
status: todo
depends: [T-082, T-075, T-076]
size: M
model: sonnet
human_input: none
---
# T-084: Results table UI for observer and researcher, with credits

## Goal
Observer and researcher see the analysis on the response page as it fills in, with credits to ASTAP, ESA/Gaia/DPAC, Siril and FFmpeg.

## Background
Design: `docs/design/frame-analysis.md` §7. UI rules: `docs/design/ui.md`, `site/src/ui` primitives; compact table density.

## Scope
1. Results section on the response page (T-075 and T-076 pages): tabs per type, sortable columns per type (§3), summary row, progress while `analyzing`, "not solved" reasons, flags where header hints disagree, status badges (`analysis-failed` with an explanation).
2. CSV export of the table.
3. Credits beneath the table: "Plate solving by ASTAP, Han Kleijn, hnsky.org. Star data: ESA/Gaia/DPAC (Gaia DR3). File conversion by Siril (siril.org); video decoding by FFmpeg (ffmpeg.org)." (Siril/FFmpeg lines only when used for that response.)
4. Tests: rows render per type, paging, progress state, credits present, export content.

## Out of scope
- Downloads of imagery.

## Acceptance criteria
- [ ] Scope 1–4.
- [ ] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix site test
tools/ci.sh
```

## Follow-ups
-

## Progress log
