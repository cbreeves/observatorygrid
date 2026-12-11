---
id: T-136
title: Researcher approval: idempotent retries and partial-failure status in the admin UI
milestone: M17 Follow-ups and hardening
status: todo
depends: []
size: M
model: opus
human_input: none
---
# T-136: Researcher approval: idempotent retries and partial-failure status in the admin UI

## Goal
Retried approvals can't apply twice, and admins see when a decision was only partly applied.

## Background
Sources: T-050 #2, T-050 #3, T-055 #1. Read the full text of each source follow-up in that ticket's `## Follow-ups` section before starting.

## Scope
1. Use a `ClientRequestToken` (or an equivalent idempotency key) on the approval transactions so retries are idempotent; tests.
2. Show `not_applied` / `partially_applied` results and the audit entry's status in the Admin UI (decision dialog and Audit tab).
3. Document the 409 `excluded` answer on approval in `docs/design/researcher-applications.md`.

## Out of scope
- Anything not listed above: put it under Follow-ups.

## Acceptance criteria
- [ ] Idempotent retries; statuses shown; doc updated; tests; `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test && npm --prefix site test -- --run
tools/ci.sh
```

## Follow-ups
-

## Progress log
