---
id: T-129
title: Photometry for Custom requests: form checkbox and comparison stars
milestone: M17 Follow-ups and hardening
status: done
depends: [T-128, T-105]
size: M
model: opus
human_input: none
---
# T-129: Photometry for Custom requests: form checkbox and comparison stars

## Goal
A researcher can ask for photometry on a Custom request, and such requests get comparison stars like transit and variable-star requests.

## Background
Sources: T-104 #2, T-104 #3. The `photometry` flag exists in `shared/requests/types.ts` and `validate.ts` (T-104), but the request form has no checkbox for it, and `needsComparisonStars` covers transit and variable only. Read the full text of each source follow-up in that ticket's `## Follow-ups` section before starting.

## Scope
1. Add the "Photometry" checkbox to the Custom science case in the request wizard, with a tip.
2. Make `needsComparisonStars` include Custom requests with photometry on; tests.
3. Update the help article on creating requests and `docs/design/photometry.md`.

## Out of scope
- Anything not listed above: put it under Follow-ups.

## Acceptance criteria
- [x] Custom requests can ask for photometry and get comparison stars.
- [x] Tests; `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test && npm --prefix site test -- --run
tools/ci.sh
```

## Follow-ups
- `CheckField` (`site/src/ui/Field.tsx`) gained optional `tip` and `hintId` props for this checkbox; `docs/design/ui.md` and the UI gallery (`site/src/dev/UiGallery.tsx`) could show the variant.
- `site/src/researcher/keyboard.test.tsx` ("the empty form: tab order follows the page") timed out once at 5 s under the parallel load of `tools/check.sh`; it passes alone and in `tools/ci.sh`. It may need a longer timeout.

## Progress log

### 2026-12-10
- An earlier run left no changes in this worktree, so the work started from the ticket. Both dependencies (T-128, T-105) are `done`. Source: T-104 follow-ups #2 and #3.
- `shared/photometry/comparison-sources.ts`: `needsComparisonStars` now takes the request data (`scienceCase`, `photometry`) and follows `photometryCaseOf`. Transit, variable-star and Custom requests with `photometry: true` get comparison stars. `PHOTOMETRY_SCIENCE_CASES` is removed (nothing else used it). `api/src/lib/comparison-stars.ts` passes `request.data`. Because the requests handler refreshes comparison stars on every edit of a published request, turning the flag on fetches stars and turning it off removes them.
- Request wizard: `Form.photometry` (`site/src/requests/form.ts`), loaded from a stored request. It is sent only when the case is Custom, and its errors map to the Science case step. When Custom is chosen, the Science case step shows a **Photometry** checkbox with a hint and a glossary tip (`request-photometry`). The Review step lists it for Custom. `CheckField` takes an optional `tip`, placed outside the `<label>` so the button is not inside the label, plus a `hintId`; a new `.check-label-row` style in `primitives.css` supports it.
- Help: new `#photometry` section in `creating-a-request.html`. `docs/design/photometry.md` decision 1 (request form) and decision 3's access path now cover Custom photometry.
- Tests: `api/test/comparison-stars.test.ts` covers `needsComparisonStars` for every case and flag, and a Custom request getting stars with the flag on and losing them when it is turned off. `site/src/requests/researcher.test.tsx` has a new "photometry on a Custom request (T-129)" block: the checkbox shows only for Custom and has a tip, is sent as `photometry: true`, is never sent for another case, and shows ticked when editing. The help test now also requires the `photometry` anchor.
- Verify: `npm --prefix api test` 917 pass, 0 fail; `npm --prefix site test -- --run` 524 pass. `tools/check.sh` had one timeout in an unrelated test (`site/src/researcher/keyboard.test.tsx`) under load; it passes when run alone (see Follow-ups). `tools/ci.sh`: CI OK, every step passed.
- Deviations: none. No AWS access, no new dependencies.
