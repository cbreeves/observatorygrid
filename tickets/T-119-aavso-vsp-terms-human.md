---
id: T-119
title: Record AAVSO's answer on VSP terms and revisit the provisional acceptance (human)
milestone: M13 Photometry
status: todo
depends: []
size: S
human_input: required
---
# T-119: Record AAVSO's answer on VSP terms and revisit the provisional acceptance (human)

## Goal
AAVSO's written answer on using VSP comparison sequences is recorded, and the provisional acceptance of 2026-12-10 (T-102) is confirmed, adapted or withdrawn before anything charges money or depends on it.

## Background
AAVSO publishes no terms of use for VSP that we could find (https://www.aavso.org/terms-use answers 404; the Data Usage Guidelines of 2025-10-01 only cover acknowledgements in publications). On 2026-12-10 the human accepted VSP provisionally and asked aavso@aavso.org in writing about automated server-side access, storing sequences with requests, display and CSV / AAVSO Extended File Format export, use in a service that may charge fees, and credit wording. Decision and details: T-102's Progress log, `analysis/THIRD-PARTY.md` ("Comparison-star sources"), `docs/design/photometry.md` §2 decision 3, CLAUDE.md rule 1. The same condition applies as for Gaia data: **before ObservatoryGrid charges for anything, AAVSO's answer must be recorded.**

## Scope
1. Send the request to aavso@aavso.org (draft kept outside the repository) and note the date sent below.
2. When AAVSO replies, record the answer (quoted, dated, with who answered) in `analysis/THIRD-PARTY.md`, and adjust the credit lines if AAVSO asks for different wording.
3. Decide: confirm VSP (remove "provisional" from rule 1, THIRD-PARTY.md and photometry.md), adapt the use to AAVSO's conditions (new ticket), or withdraw it (`usable: false` in `shared/photometry/comparison-sources.ts`, new ticket).
4. `tools/tickets/tickets.py set T-119 done`.

## Out of scope
- Wiring the VSP module into the requests Lambda (T-102's Follow-up).
- Gaia DR3 terms (ESA request of 2026-12-09, CLAUDE.md rule 1).

## Acceptance criteria
- [ ] Request sent to AAVSO (date recorded).
- [ ] AAVSO's answer recorded in `analysis/THIRD-PARTY.md`.
- [ ] Provisional acceptance confirmed, adapted or withdrawn, and rule 1 updated to match.

## Verify
```bash
grep -n -i 'aavso' analysis/THIRD-PARTY.md CLAUDE.md
```

## Follow-ups
-

## Progress log
