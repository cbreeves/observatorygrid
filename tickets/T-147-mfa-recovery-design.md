---
id: T-147
title: Design self-service recovery for a lost authenticator
milestone: M17 Follow-ups and hardening
status: todo
depends: []
size: M
model: opus
human_input: none
---
# T-147: Design self-service recovery for a lost authenticator

## Goal
A design for letting a user who lost their authenticator app regain access without emailing us, as secure as the sign-in it protects.

## Background
Source: T-090 #1. Today help says there is no self-service recovery (email the privacy contact). Authentication changes need care and failure-path tests (rule 3). The human approves the design in T-148 before anything is built (T-149).

## Scope
1. Write `docs/design/account-recovery.md`: options (one-time recovery codes generated at MFA enrolment, a second authenticator, email-plus-delay recovery, admin-assisted reset with audit), how each works with Cognito (what it supports natively and what it doesn't), threat model (account takeover via email, phishing, social engineering), what's audited, rate limits, and the effect on admins (who must keep MFA).
2. Recommend one option and list the code, template, legal-text (Privacy Policy) and help changes it needs, and the tests (expired, tampered, missing, reused codes).
3. No code changes in this ticket.

## Out of scope
- Anything not listed above: put it under Follow-ups.

## Acceptance criteria
- [ ] Design doc written with a recommendation, threat model and test plan; `tools/ci.sh` passes.

## Verify
```bash
tools/ci.sh
```

## Follow-ups
-

## Progress log
