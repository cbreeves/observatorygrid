---
id: T-112
title: Apply the approved contact-message Privacy Policy row
milestone: M14 Contact and Inbox
status: done
depends: [T-108, T-060]
size: S
model: sonnet
human_input: none
---
# T-112: Apply the approved contact-message Privacy Policy row

## Goal
The Privacy Policy carries exactly the approved contact-message row.

## Background
Approved text: `docs/design/contact-inbox.md` §7 as left by T-108. Follow T-060's pattern (effective date, tests).

## Scope
1. Add the row to `site/src/legal/Privacy.tsx`; bump the effective date.
2. Test the text renders.

## Out of scope
- Wording changes.

## Acceptance criteria
- [x] Scope 1–2.
- [x] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix site test
tools/ci.sh
```

## Follow-ups
-

## Progress log

- 2026-12-10: Added the "Messages you send us" row to `site/src/legal/Privacy.tsx` with the §7 wording (approved as is by T-108; the bold lead-in and source/purpose split into the table's columns, no wording changes). Added `site/src/legal/ContactPolicy.test.tsx` (row text renders). `LEGAL.effective` was already `2026-12-10` (bumped by T-060/T-077 today), so it is unchanged; the existing test pins it. Verify: `npm --prefix site test` passes; `tools/ci.sh` CI OK. Note: `docs/design/contact-inbox.md` §7 heading still says "draft" (not edited; outside scope).
