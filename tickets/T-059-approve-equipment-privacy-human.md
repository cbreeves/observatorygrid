---
id: T-059
title: Approve the Privacy Policy addition for equipment and sites (human)
milestone: M8 Observers and equipment
status: todo
depends: []
size: S
human_input: required
---
# T-059: Approve the Privacy Policy addition for equipment and sites (human)

## Goal
The wording that tells users what equipment and site data is collected, why, and who sees it is approved before the feature is turned on.

## Background
Design: `docs/design/equipment.md` §8 has the proposed row. Equipment lists and exact site locations are new personal data; the general Privacy Policy must cover them.

## Scope
1. Read `docs/design/equipment.md` §8 (and §6 for what it promises: only you can see it, locations encrypted, deleted with your account).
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
