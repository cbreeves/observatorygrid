---
id: T-061
title: Deploy observers and equipment, and check (human)
milestone: M8 Observers and equipment
status: todo
depends: [T-055, T-058, T-060]
size: S
human_input: required
---
# T-061: Deploy observers and equipment, and check (human)

## Goal
Default grants, exclusions and the equipment feature are live; the checks pass; the `observers` flag is on for everyone.

## Background
Design: `docs/design/equipment.md`. Ships dark behind the `observers` flag until step 3.

## Scope
1. Deploy: `python3 infrastructure/deploy.py api --review` (look at the change set: `EquipmentTable`, `EquipmentFunction`, its IAM and KMS condition), then `api`, `authz-bootstrap --admin-email <you>`, `site`.
2. Check (flag still off):
   - [ ] Admin → Roles shows **Everyone (signed in)** with `observer`, and `admin` excluding `observer` and `researcher`.
   - [ ] Your admin account: Users tab shows `observer` and `researcher` struck through (excluded by admin).
   - [ ] No Equipment item anywhere; `/equipment` is not found.
3. Turn `observers` on for **everyone** (Admin → Features), then with your test account:
   - [ ] Equipment appears in the left nav; add an OTA, a reducer, a camera, a filter wheel with filters, a mount and a site.
   - [ ] Build a train: the capability panel's numbers look right for your gear; saving shows them in the list.
   - [ ] Deleting an item used by a train is refused, naming the train.
   - [ ] In the AWS console, `EquipmentTable`'s site item shows the location only as ciphertext.
   - [ ] Your admin account still has no Equipment item, and `GET /api/equipment` gives 403.
   - [ ] Deleting the test account removes its equipment (the partition is empty in the console).
   - [ ] The Privacy page shows the new row and date.
4. Record the results below, then `tools/tickets/tickets.py set T-061 done`.

## Out of scope
- Matching.

## Acceptance criteria
- [ ] All checks pass.

## Verify
```bash
# see Scope
```

## Follow-ups
-

## Progress log
