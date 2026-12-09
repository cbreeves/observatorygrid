---
id: T-060
title: Add the equipment and request rows to the Privacy Policy, and the requests section to the Terms
milestone: M8 Observers and equipment
status: todo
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
- [ ] The row and date are on the Privacy page, with tests.
- [ ] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix site test
tools/ci.sh
```

## Follow-ups
-

## Progress log
