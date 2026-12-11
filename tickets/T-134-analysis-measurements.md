---
id: T-134
title: Analysis measurements: limiting magnitude, per-row consistency marks, small-star FWHM
milestone: M17 Follow-ups and hardening
status: todo
depends: [T-104]
size: M
model: opus
human_input: none
---
# T-134: Analysis measurements: limiting magnitude, per-row consistency marks, small-star FWHM

## Goal
Improve three measurements the request-fit report and results table rely on.

## Background
Sources: T-100 #2, T-100 #4, T-098 #6. Read the full text of each source follow-up in that ticket's `## Follow-ups` section before starting.
- `limitingMag` is always "unknown" (`shared/responses/fit.ts`); with T-104's photometric zero point it can be measured.
- Header-consistency findings show only on the report, not on the table rows (`QualityPanels.tsx`).
- Superpixel FWHM reads high below about 3.5 px (unverified whether it matters).

## Scope
1. Measure `limitingMag` from the zero point and the background noise where photometry ran; keep "unknown" otherwise; tests with synthetic frames.
2. Mark rows that have consistency findings in the results table (and the CSV), with tests.
3. Check the small-star FWHM bias on synthetic CFA frames; correct it if it matters for the request-fit thresholds, or record why not.

## Out of scope
- Anything not listed above: put it under Follow-ups.

## Acceptance criteria
- [ ] All three done or explained; tests; `tools/ci.sh` passes.

## Verify
```bash
tools/check.sh --area analysis
npm --prefix site test -- --run
tools/ci.sh
```

## Follow-ups
-

## Progress log
