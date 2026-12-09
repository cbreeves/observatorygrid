---
id: T-059
title: Approve the Privacy Policy and Terms additions for equipment and requests (human)
milestone: M8 Observers and equipment
status: todo
depends: []
size: S
human_input: required
---
# T-059: Approve the Privacy Policy and Terms additions for equipment and requests (human)

## Goal
The wording that tells users what equipment, site and commitment data is collected, why and who sees it, and the Terms section on request credit and data, is approved before either feature is turned on.

## Background
Design: `docs/design/equipment.md` §8 has the proposed text: two Privacy Policy rows (equipment and sites; request commitments) and a Terms section (science requests and your data). Equipment lists, exact site locations and what a researcher sees on commitment are new personal data; the Terms section now only frames commitments and credit (revised 2026-12-09: observation hosting and licensing are approved separately in T-069, `docs/design/request-responses.md` §9). See also `docs/design/science-requests.md` §2 and §8.

## Scope
1. Read `docs/design/equipment.md` §8 (and §6 for what it promises: only you can see it, locations encrypted, deleted with your account; and `science-requests.md` §2 decision 3 for what commitments share).
2. Edit the wording in §8 if needed, and commit it.
3. Record the approval below, then `tools/tickets/tickets.py set T-059 done`; T-060 applies it to the site.

## Out of scope
- Changing the feature.

## Acceptance criteria
- [ ] The §8 wording is approved (as is, or edited).

## Verify
```bash
# review docs/design/equipment.md §8
```

## Follow-ups
-

## Progress log
