---
id: T-133
title: Help gaps: train-builder tips, access rule, wizard jump links, licence link
milestone: M17 Follow-ups and hardening
status: done
depends: []
size: M
model: sonnet
human_input: none
---
# T-133: Help gaps: train-builder tips, access rule, wizard jump links, licence link

## Goal
Fill the gaps the help tickets left open.

## Background
Sources: T-093 #1, T-097 #1, T-095 #2, T-096 #1. Read the full text of each source follow-up in that ticket's `## Follow-ups` section before starting.

## Scope
1. Tips for the train builder's slots and capability rows (`site/src/equipment/TrainsTab.tsx`).
2. The analysis articles are visible to observers or researchers (an OR access rule in `site/src/help/index.ts`; extend the access model if needed, with tests).
3. "Jump to" links from the request wizard's error summary to each invalid requirement.
4. `help/articles/observation-license.html` links to `/legal/observation-license` instead of `/terms#science-requests`.

## Out of scope
- Anything not listed above: put it under Follow-ups.

## Acceptance criteria
- [x] All four done with tests (keyboard and axe where they apply); `tools/ci.sh` passes.

## Verify
```bash
npm --prefix site test -- --run
tools/ci.sh
```

## Follow-ups
-

## Progress log
- 2026-12-10: Done.
  1. `TrainsTab.tsx`: tips on every slot select (mount, optics, corrector, camera, wheel, wheel slots, fixed filter, guider/guide camera, focuser, timing, spectrograph, default site) and on the capability rows (focal length, f-ratio, image scale, FOV, resolving power, sampling, payload, timing, limiting magnitude); 13 new glossary entries (`train-*`, `resolving-power`) linking to `imaging-trains`.
  2. `features/access.tsx`: `Access.anyPermission` (OR list; ANDs with `feature`/`permission`). The analysis articles now use `{feature: 'responses', anyPermission: ['observer', 'requests:create']}`.
  3. Wizard review step: each problem inside a requirement gets a "Jump to <requirement> requirement" button that opens the Requirements step with that field focused and its errors showing (the in-step error summary already linked to fields).
  4. `observation-license.html` now links to `/legal/observation-license` (the Terms link stays as a second reference).
  Tests: access truth table, analysis-help access (neither role, signed-out), train builder tips, review jump link; existing axe/keyboard tests pass unchanged. Verify: `npm --prefix site test -- --run` (526 passed), `tools/ci.sh` OK.
