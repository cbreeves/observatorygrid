---
id: T-129
title: Photometry for Custom requests: form checkbox and comparison stars
milestone: M17 Follow-ups and hardening
status: todo
depends: [T-128, T-105]
size: M
model: opus
human_input: none
---
# T-129: Photometry for Custom requests: form checkbox and comparison stars

## Goal
A researcher can ask for photometry on a Custom request, and such requests get comparison stars like transit and variable-star requests.

## Background
Sources: T-104 #2, T-104 #3. The `photometry` flag exists in `shared/requests/types.ts` and `validate.ts` (T-104), but the request form has no checkbox for it, and `needsComparisonStars` covers transit and variable only. Read the full text of each source follow-up in that ticket's `## Follow-ups` section before starting.

## Scope
1. Add the "Photometry" checkbox to the Custom science case in the request wizard, with a tip.
2. Make `needsComparisonStars` include Custom requests with photometry on; tests.
3. Update the help article on creating requests and `docs/design/photometry.md`.

## Out of scope
- Anything not listed above: put it under Follow-ups.

## Acceptance criteria
- [ ] Custom requests can ask for photometry and get comparison stars.
- [ ] Tests; `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test && npm --prefix site test -- --run
tools/ci.sh
```

## Follow-ups
-

## Progress log
