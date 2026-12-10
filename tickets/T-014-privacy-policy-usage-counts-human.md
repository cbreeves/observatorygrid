---
id: T-014
title: Approve the Privacy Policy addition on usage counts (human)
milestone: M2 Usage
status: done
depends: []
size: S
human_input: required
---
# T-014: Approve the Privacy Policy addition on usage counts (human)

## Goal
The Privacy Policy tells visitors, accurately, that page views and feature use are counted in total, before the beacon goes live (T-016).

## Background
Design: `docs/design/usage-counting.md` §7 has the proposed paragraph; §2 explains why counting isn't tracking under the current policy.

## Scope
1. Read the paragraph in §7. Change it in the design doc if you want different wording.
2. Apply it to `site/src/legal/Privacy.tsx` (under "What we collect", after the table), and bump `LEGAL.effective` in `site/src/legal/details.ts`. Do it yourself, or ask Claude to apply the approved text exactly.
3. Commit, then `tools/tickets/tickets.py set T-014 done`.

## Acceptance criteria
- [x] Wording approved and applied; effective date bumped.

## Follow-ups
-

## Progress log
- 2026-12-09: §7 wording approved by the human as written. Applied verbatim to `site/src/legal/Privacy.tsx` (after the "What we collect" table); `LEGAL.effective` bumped to 2026-12-09.
