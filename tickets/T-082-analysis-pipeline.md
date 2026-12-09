---
id: T-082
title: Analysis pipeline: submit starts the execution, live rows, status, emails, re-run, analysis API
milestone: M11 Frame analysis
status: todo
depends: [T-080, T-081, T-072, T-073]
size: L
model: opus
human_input: none
---
# T-082: Analysis pipeline: submit starts the execution, live rows, status, emails, re-run, analysis API

## Goal
Submitting a response starts its analysis; rows appear in the table as frames finish; statuses, the analysis-ready email and admin re-run work; both parties read the results through the API.

## Background
Design: `docs/design/frame-analysis.md` §1, §3 (results), §6 (start, execution names), §7 (API, emails), §8 (failures). Tests stub AWS clients.

## Scope
1. Task entrypoint `analyze`: reads the response's file items, streams each file, writes `ANALYSIS#…` rows as they finish (skipping files that already have one, for retries), writes the summary and status `analyzed`; per-file failures become rows with reasons.
2. Submit (`ResponsesFunction`) starts the execution named after the response id (duplicate start is a no-op); status `analyzing`.
3. `GET /api/responses/{id}/analysis` (observer owner and request owner; paged, filter by type); summary on the response.
4. Email to the researcher when analysis is ready (T-073's path; link only).
5. Admin re-run (`requests:moderate`, audited) for `analysis-failed`; moderation removal stops a running execution.
6. Tests: access (third parties 403/404), idempotent retries, status transitions, email once, re-run audited.

## Out of scope
- The archive step (T-083); UI (T-084).

## Acceptance criteria
- [ ] Scope 1–6.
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
