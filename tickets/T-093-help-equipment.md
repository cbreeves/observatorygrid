---
id: T-093
title: Help: equipment, imaging trains, sites, profile
milestone: M12 Help and keyboard
status: todo
depends: [T-058, T-087]
size: M
model: sonnet
human_input: none
---
# T-093: Help: equipment, imaging trains, sites, profile

## Goal
The the equipment pages (inventory screens explain themselves with tips and articles, and have tested tab order.

## Background
Help design: `docs/design/help.md` (§3 tips, §4 articles and access, §5 keyboard). Feature design: `docs/design/equipment.md`. Articles carry the feature's flag and permission in `access`, so they stay hidden while the feature is dark.

## Scope
1. Articles: Your equipment (item kinds and their fields, brand/model/revision), Imaging trains (slots, capability summary, sampling, the limiting-magnitude estimate and what it assumes), Sites (why exact location is private and encrypted, sky quality, horizon), Observer profile. Glossary and tips: focal length, aperture, f-ratio, image scale, FOV, sampling, QE, read noise, full well, global/rolling shutter, timing classes (GPS/PPS, NTP), Bortle, SQM, seeing, MPC code, AAVSO code.
2. `routes` on each article for the equipment pages (inventory, train builder, sites, profile).
3. Tab order and axe: `expectTabOrder` and `expectNoAxeViolations` on each of those screens' main states; fix order where needed.
4. Tests: articles hidden without the feature's flag or permission; tip keys exist.

## Out of scope
- Changing the feature's behaviour (record as follow-ups).

## Acceptance criteria
- [ ] Scope 1–4.
- [ ] `npm --prefix site run lint:css` passes.
- [ ] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix site test
npm --prefix site run lint:css
tools/ci.sh
```

## Follow-ups
-

## Progress log
