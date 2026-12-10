---
id: T-077
title: Apply the approved Observation License, Terms, Privacy Policy and LICENSING.md text
milestone: M10 Request responses
status: done
depends: [T-069, T-060]
size: S
model: sonnet
human_input: none
---
# T-077: Apply the approved Observation License, Terms, Privacy Policy and LICENSING.md text

## Goal
The site's Terms and Privacy Policy, the license module and `LICENSING.md` carry exactly the text approved in T-069.

## Background
Approved text: `docs/design/request-responses.md` §9 as left by T-069. T-060 applied the equipment wording to the same pages first; follow its pattern (effective dates, tests).

## Scope
1. `shared/legal/observationLicense.ts`: approved text, version and effective date.
2. A public license page (e.g. `/legal/observation-license`) linked from the Terms; Terms section §9.2; Privacy Policy row §9.3 and the sharing line; bump both documents' effective dates.
3. `LICENSING.md` "Scientific observations and research data" gains §9.4.
4. Tests: the pages render the approved text; the license page shows the module's version.

## Out of scope
- Changing the wording (T-069 owns it).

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

- 2026-12-10: Applied the text T-069 approved (unchanged from the design draft, so the license version stays 2026-12-09). `shared/legal/observationLicense.ts`: `draft: false`, effective 2026-12-10. New public page `/legal/observation-license` (`site/src/legal/ObservationLicensePage.tsx`) shows the module's text and version; linked from Terms §11 (now "Science requests and your observations", §9.2 wording). Privacy Policy: "Responses to science requests" row and the researcher sharing line (§9.3). `LEGAL.effective` bumped to 2026-12-10 for both documents. `LICENSING.md` gained the §9.4 paragraph. Tests: new `ObservationLicense.test.tsx`; updated `EquipmentPolicy.test.tsx` (heading, date) and `shared/test/responses-model.test.ts` (draft→approved, new effective date), which asserted the old draft state. Deviation: added the new route to the usage beacon routes and the API page allow-list, because a test requires every public route to be counted (like `/privacy/researchers`). Verify: `npm --prefix site test` (run within `tools/ci.sh`), `tools/ci.sh` → CI OK.
