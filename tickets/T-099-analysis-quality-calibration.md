---
id: T-099
title: Quality flags and calibration completeness
milestone: M11 Frame analysis
status: todo
depends: [T-098]
size: M
model: opus
human_input: none
---
# T-099: Quality flags and calibration completeness

## Goal
Each frame carries quality flags (clouds, trails, tracking, focus, duplicates) and each response says whether its calibration frames fit its lights.

## Background
Design: `docs/design/frame-analysis.md` §3.3 (flags), §3.4 (completeness). No real observation files in the repository (CLAUDE.md rule 7): fixtures are synthetic, generated in tests.

## Scope
1. Per-frame flags with documented thresholds: transparency drop, trails (Hough on the star-masked, background-subtracted image), elongation and its direction, drift between consecutive solved frames, focus vs the set's best, duplicates (SHA-256 while streaming, or identical statistics).
2. Set-level calibration completeness per science group (§3.4), with "what would fix it" sentences.
3. Rows and summary carry flags and completeness; schema version bumped in `shared/responses/analysis.ts`.
4. Tests on synthetic sets: a cloudy frame, a trail, elongated stars, drift, a duplicate, missing flats for one filter, darks at the wrong temperature.

## Out of scope
- Request comparison (T-100).

## Acceptance criteria
- [ ] Scope 1–4.
- [ ] `tools/ci.sh` passes.

## Verify
```bash
tools/check.sh --area analysis
tools/ci.sh
```

## Follow-ups
-

## Progress log
