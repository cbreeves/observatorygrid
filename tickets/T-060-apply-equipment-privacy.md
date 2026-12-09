---
id: T-060
title: Add the equipment and sites row to the Privacy Policy
milestone: M8 Observers and equipment
status: todo
depends: [T-059]
size: S
model: sonnet
human_input: none
---
# T-060: Add the equipment and sites row to the Privacy Policy

## Goal
The Privacy page has the approved "Equipment and observing sites" row and a new effective date.

## Background
The approved wording is in `docs/design/equipment.md` §8 (T-059). The Privacy page is `site/src/legal/Privacy.tsx` (`LEGAL.effective` holds the date). This ticket applies exactly the approved text (CLAUDE.md rule 7: no rewording).

## Scope
1. Add the row to "What we collect" in `Privacy.tsx`, using §8's text verbatim, in the table's existing structure.
2. Bump `LEGAL.effective` to the date this ticket runs.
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
