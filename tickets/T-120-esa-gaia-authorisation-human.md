---
id: T-120
title: Record ESA's answer on Gaia data authorisation and revisit the non-commercial decision (human)
milestone: M11 Frame analysis
status: todo
depends: []
size: S
human_input: required
---
# T-120: Record ESA's answer on Gaia data authorisation and revisit the non-commercial decision (human)

## Goal
ESA's written answer on using Gaia DR3 data is recorded, and the decision of 2026-12-09 (T-079) is confirmed, adapted or withdrawn, before ObservatoryGrid charges for anything.

## Background
Gaia data are licensed CC BY-NC 3.0 IGO (https://www.cosmos.esa.int/web/gaia-users/license), and ESA's terms (https://www.cosmos.esa.int/web/esdc/terms-and-conditions) require a licence request to data.licences@esa.int "prior to any commercial use … including any use or application that directly or indirectly generates a financial gain". On 2026-12-09 the human admitted Gaia DR3 data (ASTAP's D50 star database in the analysis image, and the test extract) for non-commercial use while nothing is charged, and is requesting ESA's authorisation with a paper on the project. Researcher downloads are planned as pay-per-use (`docs/design/request-responses.md` decision 7). Decision and details: T-079's Progress log, CLAUDE.md rule 1, `docs/design/frame-analysis.md` §5, `analysis/THIRD-PARTY.md`. **Before ObservatoryGrid charges for anything, ESA's written authorisation must be recorded.**

## Scope
1. Send the request to data.licences@esa.int with the project paper (draft kept outside the repository) and note the date sent below.
2. When ESA replies, record the answer (quoted, dated, with the reference ESA gives) in `analysis/THIRD-PARTY.md`.
3. Decide: confirm (update rule 1 and `frame-analysis.md` §5 to cite the authorisation and drop the before-charging condition), adapt to ESA's conditions (new ticket), or, if ESA declines, reassess: another catalogue, or no charging (new ticket).
4. `tools/tickets/tickets.py set T-120 done`.

## Out of scope
- AAVSO VSP terms (T-119).

## Acceptance criteria
- [ ] Request sent to ESA (date recorded).
- [ ] ESA's answer recorded in `analysis/THIRD-PARTY.md`.
- [ ] The decision confirmed, adapted or withdrawn, and rule 1 updated to match.

## Verify
```bash
grep -n -i 'gaia' analysis/THIRD-PARTY.md CLAUDE.md docs/design/frame-analysis.md
```

## Follow-ups
-

## Progress log
