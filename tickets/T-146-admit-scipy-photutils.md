---
id: T-146
title: Admit scipy's bundled runtime libraries; use photutils for star measurement
milestone: M17 Follow-ups and hardening
status: todo
depends: []
size: M
model: opus
human_input: none
---
# T-146: Admit scipy's bundled runtime libraries; use photutils for star measurement

## Goal
scipy (with its bundled `libquadmath`) and photutils are admitted in the analysis image, and star measurement uses photutils where it measures better.

## Background
Source: T-080 #1. The scipy manylinux wheel (a hard dependency of photutils) bundles `libquadmath` (LGPL-2.1-or-later) in `scipy.libs/`. Rule 1 excludes LGPL. The human decided (2026-12-10) to admit it: scipy's bundled runtime libraries only, unmodified dynamic libraries, in the analysis image, never distributed outside the AWS account. Read the full text of each source follow-up in that ticket's `## Follow-ups` section before starting.

## Scope
1. Record the decision: amend CLAUDE.md rule 1 (one sentence naming scipy's bundled runtime libraries, dated, citing this ticket), `docs/design/frame-analysis.md` §5, `analysis/THIRD-PARTY.md`, and a per-version entry with the reason in `tools/license-exceptions.json`.
2. Add scipy and photutils (BSD-3-Clause) to `analysis/requirements.txt`, pinned.
3. Swap `stats`'s numpy star measurement for photutils where it improves accuracy (centroids, FWHM, background); compare both on synthetic frames with known values and keep the better one, recording the comparison in the log.
4. The `licenses` CI step passes with the exception; nothing else LGPL comes in.

## Out of scope
- Anything not listed above: put it under Follow-ups.

## Acceptance criteria
- [ ] Decision recorded in rule 1, §5, THIRD-PARTY.md and license-exceptions.json.
- [ ] photutils used where better, with the comparison logged.
- [ ] `tools/ci.sh` passes.

## Verify
```bash
tools/check.sh --area analysis --area licenses
tools/ci.sh
```

## Follow-ups
-

## Progress log
