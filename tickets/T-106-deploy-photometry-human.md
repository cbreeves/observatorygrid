---
id: T-106
title: Deploy photometry and check (human)
milestone: M13 Photometry
status: todo
depends: [T-104, T-105, T-085]
size: S
human_input: required
---
# T-106: Deploy photometry and check (human)

## Goal
Photometry runs in AWS on a real time series and the light curve is sensible.

## Background
Design: `docs/design/photometry.md`. Use your own frames of a known variable or a transit (never committed).

## Scope
1. Deploy `analysis-image`, `analysis`, `api`, `site` (`--review` first).
2. Submit a time series to a transit or variable-star test request.
   - [ ] Photometry runs only for those science cases.
   - [ ] The light curve shows the expected variation; excluded frames are greyed.
   - [ ] Times are labelled as header-derived; BJD_TDB present.
   - [ ] AAVSO export opens in a text editor with your observer code; CSV complete.
   - [ ] Comparison-star credits shown when catalog data was used.
3. Record results; `tools/tickets/tickets.py set T-106 done`.

## Out of scope
- Fitting.

## Acceptance criteria
- [ ] All checks pass.

## Verify
```bash
# see Scope
```

## Follow-ups
-

## Progress log
