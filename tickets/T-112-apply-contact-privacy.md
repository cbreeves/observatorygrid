---
id: T-112
title: Apply the approved contact-message Privacy Policy row
milestone: M14 Contact and Inbox
status: todo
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
- [ ] Scope 1–2.
- [ ] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix site test
tools/ci.sh
```

## Follow-ups
-

## Progress log
