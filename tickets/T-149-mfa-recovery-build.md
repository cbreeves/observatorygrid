---
id: T-149
title: Build self-service recovery for a lost authenticator
milestone: M17 Follow-ups and hardening
status: todo
depends: [T-148]
size: L
model: opus
human_input: none
---
# T-149: Build self-service recovery for a lost authenticator

## Goal
Users can recover from a lost authenticator app as the approved design describes.

## Background
Design: `docs/design/account-recovery.md` (approved in T-148). Rule 3: authentication changes need tests covering the failure paths (expired, tampered, missing, wrong audience, reused).

## Scope
1. Build what the approved design specifies: API, any Cognito configuration in the templates, the site's enrolment and recovery screens, audit entries.
2. Update the help article on MFA (it currently says there is no self-service recovery) and, if the design says so, propose Privacy Policy wording: legal text changes go to the human (set `blocked` with the wording).
3. Failure-path tests; keyboard and axe tests for the new screens; deploy docs updated (rule 6).

## Out of scope
- Anything not listed above: put it under Follow-ups.

## Acceptance criteria
- [ ] Recovery works as designed; failure paths tested; help updated; `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test && npm --prefix site test -- --run
tools/ci.sh
```

## Follow-ups
-

## Progress log
