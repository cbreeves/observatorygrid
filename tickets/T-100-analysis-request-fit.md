---
id: T-100
title: Request-fit report and header-consistency checks; API
milestone: M11 Frame analysis
status: todo
depends: [T-099, T-082]
size: M
model: opus
human_input: none
---
# T-100: Request-fit report and header-consistency checks; API

## Goal
Each analyzed response has a checklist of how well it meets its request, and header-only facts are checked for consistency.

## Background
Design: `docs/design/frame-analysis.md` §3.3 (header consistency), §3.5 (request-fit report), decision 1. Request evaluators from `shared/requests` (T-062).

## Scope
1. Header-consistency checks (§3.3 last bullet) as flags with reasons.
2. Request-fit report (§3.5): integration per target and filter, window/campaign coverage and gaps, thresholds (FWHM, SNR, limiting magnitude, exposure, timing class), excluded frames; pass/fail/unknown with reasons, reusing the matching checklist's wording style.
3. Stored on the response; `GET /api/responses/{id}` returns it to both parties.
4. Tests: coverage with gaps, threshold pass/fail/unknown, header inconsistencies (exposure vs dark signal, out-of-order times).

## Out of scope
- UI (T-101).

## Acceptance criteria
- [ ] Scope 1–4.
- [ ] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test
tools/check.sh --area analysis
tools/ci.sh
```

## Follow-ups
-

## Progress log
