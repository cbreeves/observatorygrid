---
id: T-133
title: Help gaps: train-builder tips, access rule, wizard jump links, licence link
milestone: M17 Follow-ups and hardening
status: todo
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
- [ ] All four done with tests (keyboard and axe where they apply); `tools/ci.sh` passes.

## Verify
```bash
npm --prefix site test -- --run
tools/ci.sh
```

## Follow-ups
-

## Progress log
