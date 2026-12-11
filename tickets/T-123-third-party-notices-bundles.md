---
id: T-123
title: Third-party licence notices in the API and site bundles
milestone: M17 Follow-ups and hardening
status: todo
depends: []
size: M
model: opus
human_input: none
---
# T-123: Third-party licence notices in the API and site bundles

## Goal
The distributed API bundles and site build carry the licence notices their MIT/BSD/ISC dependencies require.

## Background
Source: T-062 #1. `api/build.mjs` bundles with `legalComments: 'none'`, and the site build ships no notices file, so the copyright and permission notices that MIT, BSD and ISC require are dropped. This is licensing compliance (CLAUDE.md rule 1). Read the full text of each source follow-up in that ticket's `## Follow-ups` section before starting.

## Scope
1. Generate a third-party notices file for each bundle from the dependencies actually bundled (e.g. esbuild's `legalComments: 'external'` or a metafile-driven generator for the API; a Vite/Rollup-based generator or a script over the bundle's module list for the site). Include each package's licence text and copyright lines; for MPL-2.0 packages, say where the source is.
2. Ship them: the site's notices at a stable URL (e.g. `/third-party-notices.txt`) linked from the footer or `/legal`, the API's next to each bundle in `dist/<handler>/`.
3. Add a CI check (in the `licenses` step or the build) that fails if a bundled package is missing from its notices file.
4. Record the approach in `LICENSING.md`. Any new tool dependency must pass the licence check.

## Out of scope
- Anything not listed above: put it under Follow-ups.

## Acceptance criteria
- [ ] Every bundled third-party package appears with its licence text in the shipped notices.
- [ ] The site links to its notices.
- [ ] A CI check guards it; `LICENSING.md` updated; `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api run build && npm --prefix site run build
tools/ci.sh
```

## Follow-ups
-

## Progress log
