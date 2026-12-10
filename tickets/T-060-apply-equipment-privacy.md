---
id: T-060
title: Add the equipment and request rows to the Privacy Policy, and the requests section to the Terms
milestone: M8 Observers and equipment
status: done
depends: [T-059]
size: S
model: sonnet
human_input: none
---
# T-060: Add the equipment and request rows to the Privacy Policy, and the requests section to the Terms

## Goal
The Privacy page has the approved "Equipment and observing sites" and "Request commitments" rows, the Terms page has the "Science requests and your data" section, and both have new effective dates.

## Background
The approved wording is in `docs/design/equipment.md` §8 (T-059). The Privacy page is `site/src/legal/Privacy.tsx` (`LEGAL.effective` holds the date). This ticket applies exactly the approved text (CLAUDE.md rule 7: no rewording).

## Scope
1. Add both rows to "What we collect" in `Privacy.tsx`, and the section to `Terms.tsx`, using §8's text verbatim, in each page's existing structure.
2. Bump the effective dates (`LEGAL.effective`, and the Terms' date if it has its own) to the date this ticket runs.
3. Tests: the row's text is present; the effective date changed (update the tests that pin the old date, saying which in the log).

## Out of scope
- Any other policy text.

## Acceptance criteria
- [x] The row and date are on the Privacy page, with tests.
- [x] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix site test
tools/ci.sh
```

## Follow-ups
-

## Progress log

- 2026-12-09: Added the "Equipment and observing sites" and "Request commitments" rows (§8 text verbatim) to "What we collect" in `Privacy.tsx`, and the "Science requests and your data" section to `Terms.tsx` as section 11 (Changes and Contact became 12 and 13; no cross-references pointed at them; the survival clause cites 5, 8, 9, 10, unaffected). `LEGAL.effective` (shared by both pages; Terms has no date of its own) is already 2026-12-09, the date this ticket ran, so no value change was needed. No existing test pinned the old date; new `site/src/legal/EquipmentPolicy.test.tsx` checks the rows, the section and that both pages show the date. Verify: `npm --prefix site test` 258 passed; `tools/ci.sh` CI OK. Deviation: none.
