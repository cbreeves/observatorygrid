---
id: T-097
title: Help: reading the analysis
milestone: M12 Help and keyboard
status: todo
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
- [ ] Scope 1–4.
- [ ] `npm --prefix site run lint:css` passes.
- [ ] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix site test
npm --prefix site run lint:css
tools/ci.sh
```

## Follow-ups
-

## Progress log
