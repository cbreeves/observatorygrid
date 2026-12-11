---
id: T-139
title: local-infra: S3 emulator, analysis stub, inbox addresses, re-runnable and erasure smoke tests
milestone: M17 Follow-ups and hardening
status: todo
depends: []
size: L
model: opus
human_input: none
---
# T-139: local-infra: S3 emulator, analysis stub, inbox addresses, re-runnable and erasure smoke tests

## Goal
The local stack can run uploads, inspection, the sweep's deletes, analysis status and inbox replies, and its smoke test can be re-run.

## Background
Sources: T-071 #3, T-074 #4, T-082 #6, T-100 #5, T-109 #5, T-034 #1, T-045 #2. Design: `docs/design/local-infra.md`. Read the full text of each source follow-up in that ticket's `## Follow-ups` section before starting.

## Scope
1. An S3 emulator for the observations bucket. Use moto's S3 (already in the stack, Apache-2.0) or another emulator whose licence passes rule 1: **not MinIO** (AGPL). Wire uploads (presigned URLs), inspection events and the sweep's deletes.
2. A local stand-in for the analysis state machine: on submit, run the `analysis/` package on the response's files (its venv or container) and write rows, or, if that's impractical, a stub that marks the response analyzed; document which.
3. Local values for `InboxNotifyAddress` and `InboxReplyTo` (the mail catcher's addresses) in `local-infra/generate.py`, so replies work.
4. `smoke.sh --reuse`: a mode that can run against a stack that has already been smoked.
5. A smoke check that erases a seeded admin and reviewer and checks the pseudonymization.
6. Everything stays behind `local-infra/guard.py` (no AWS, rule 2). Update `local-infra/README.md`.

## Out of scope
- Anything not listed above: put it under Follow-ups.

## Acceptance criteria
- [ ] Each item works locally and is documented; smoke passes twice in a row; `tools/ci.sh` passes.

## Verify
```bash
local-infra/reset.sh &  # then:
local-infra/smoke.sh && local-infra/smoke.sh --reuse
local-infra/down.sh
tools/ci.sh
```

## Follow-ups
-

## Progress log
