---
id: T-056
title: Equipment schemas, validation and optics math in shared/
milestone: M8 Observers and equipment
status: todo
depends: []
size: M
model: sonnet
human_input: none
---
# T-056: Equipment schemas, validation and optics math in shared/

## Goal
`shared/` defines equipment items, imaging trains and sites, validates them, and computes a train's capability summary, so the API and the site use identical rules and numbers.

## Background
Design: `docs/design/equipment.md` §3 (items), §4 (trains), §4.1 (the summary formulas), §5 (sites). `shared/` was created by T-051 (plain TypeScript, no runtime dependencies, imported by relative path from both sides).

## Scope
1. `shared/equipment/`: types for each item kind, trains and sites; `validateItem`, `validateTrain(train, items, sites)` and `validateSite`, returning every field error at once (the researcher rules' style).
2. `computeCapabilities(train, items, site?)` implementing §4.1 exactly: effective focal length, focal ratio, image scale, sensor size, field of view, Dawes limit, sampling (with the OSC note), filters, colour, payload state, automation.
3. Tests with worked examples, checked by hand in the test comments. For example: 80 mm f/6 refractor (480 mm) with a 0.8× reducer, camera 3.76 µm 6248×4176 → 384 mm, f/4.8, 2.02 "/px, about 211×141 arcmin; seeing 3" → 1.49 px per FWHM → `under`. Also: no corrector, Barlow ×2, OSC note, every payload band, missing weights → `unknown`, wheel slots and filter sizes, wrong item kinds, and bounds for every numeric field.
4. Export everything the API and the UI need from one entry point; no imports from `api/` or `site/`.

## Out of scope
- The API, storage and UI (T-057, T-058).

## Acceptance criteria
- [ ] Validation and `computeCapabilities` match the design, with the tests in Scope 3.
- [ ] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test
npm --prefix site test
tools/ci.sh
```

## Follow-ups
-

## Progress log
