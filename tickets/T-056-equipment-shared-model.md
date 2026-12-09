---
id: T-056
title: Equipment schemas, validation and optics math in shared/
milestone: M8 Observers and equipment
status: done
depends: []
size: M
model: sonnet
human_input: none
---
# T-056: Equipment schemas, validation and optics math in shared/

## Goal
`shared/` defines equipment items, imaging trains and sites, validates them, and computes a train's capability summary, so the API and the site use identical rules and numbers.

## Background
Design: `docs/design/equipment.md` §3 (items, including camera timing and speed, timing devices and spectrographs), §4 (trains, including the timing and spectrograph slots and `unattended`), §4.1 (the summary: also timing, speed, spectroscopy and the limiting-magnitude estimate), §5 (sites, with `permanent` and `mpcCode`), §5.1 (observer profile). These were extended for request matching (`docs/design/science-requests.md` §5 lists what each requirement reads), so every field matching needs must be in the types. `shared/` was created by T-051 (plain TypeScript, no runtime dependencies, imported by relative path from both sides).

## Scope
1. `shared/equipment/`: types for each item kind (all ten in §3), trains, sites and the observer profile; `validateItem`, `validateTrain(train, items, sites)`, `validateSite` and `validateProfile`, returning every field error at once (the researcher rules' style). Optional fields stay optional: a missing value must surface as `unknown` in the summary, never as a default. Every kind has the common identity fields `brand`, `model` and `hwRevision` (§3), validated for length, and **not** included in the capability summary; add a `displayName(item)` helper ("name, Brand Model (rev X)" with absent parts omitted) for the UI.
2. `computeCapabilities(train, items, site?)` implementing §4.1 exactly: effective focal length, focal ratio, image scale, sensor size, field of view, Dawes limit, sampling (with the OSC note), filters, colour, payload state, automation, timing (class and accuracy, including a `gps-frames` camera as its own source), speed, spectroscopy, and the limiting-magnitude estimate (with a Bortle→SQM table and documented constants).
3. Tests with worked examples, checked by hand in the test comments. For example: 80 mm f/6 refractor (480 mm) with a 0.8× reducer, camera 3.76 µm 6248×4176 → 384 mm, f/4.8, 2.02 "/px, about 211×141 arcmin; seeing 3" → 1.49 px per FWHM → `under`. Also: no corrector, Barlow ×2, OSC note, every payload band, missing weights → `unknown`, wheel slots and filter sizes, wrong item kinds, bounds for every numeric field; timing from a timing device vs a GPS camera vs missing (`unknown`); a limiting-magnitude worked example with its inputs, and `unknown` when QE, read noise or sky brightness is missing.
4. Export everything the API and the UI need from one entry point; no imports from `api/` or `site/`.

## Out of scope
- The API, storage and UI (T-057, T-058).

## Acceptance criteria
- [x] Validation and `computeCapabilities` match the design, with the tests in Scope 3.
- [x] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test
npm --prefix site test
tools/ci.sh
```

## Follow-ups
-

## Progress log
- 2026-12-09: Added `shared/equipment/` (`types.ts`, `validate.ts`, `capabilities.ts`, single entry `index.ts`) and tests `shared/test/equipment-validate.test.ts`, `equipment-capabilities.test.ts`.
  - Verification: `npm --prefix api test` (440 pass), `npm --prefix site test` (via ci.sh), `tools/ci.sh` → CI OK.
  - Decisions: `validateItem(input)`, `validateSite(input)`, `validateProfile(input)` and `validateTrain(input, items, sites)` return `{ ok, value } | { ok: false, errors }` with every field error (codes: required, invalid, too_long, too_low, too_high, too_many, duplicate, missing_item, wrong_kind, size_mismatch). A guider requires a guide camera and vice versa. A mono camera's `bayer` is dropped. Summary `filters` is an empty array for an unfiltered train. A camera whose `timing` isn't entered gives timing `unknown` even with a timing device (the camera may be the better source). A video time inserter counts as class `pc-gps-pps`.
  - Limiting magnitude: closed-form SNR 10 / 60 s model, constants in `LIMMAG`, Bortle table `BORTLE_TO_SQM` (rough mid-range values), documented in code; worked example 80 mm / QE 80% / 3.5 e- / SQM 21 / seeing 3" → 16.6. Needs QE, read noise, sky brightness and seeing (the design lists the first three; seeing is also an input, so it is also listed in `missing`); a missing obstruction counts as none.
  - Deviation: the ticket's example FOV "about 211×141 arcmin" is 210.3×140.6 by the §4.1 formula; tests assert 210.3×140.6 (hand-checked in the comment).
  - Config: `shared/tsconfig.json` includes `equipment/*.ts`; `site/tsconfig.json` gains `allowImportingTsExtensions` (shared/ imports use `.ts`, as api's tsconfig already allows), no check loosened.
