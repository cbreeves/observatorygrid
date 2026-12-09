---
id: T-019
title: Researcher application decision emails
milestone: M3 Researchers
status: todo
depends: [T-018]
size: S
model: sonnet
human_input: none
---
# T-019: Researcher application decision emails

## Goal
Applicants are emailed when their application is approved or rejected, with the reviewer's message (if any) and what they may do next.

## Background
Design: `docs/design/researcher-applications.md` §7. SES identity and configuration set come from `infrastructure/email.yaml`; look at how existing stacks import them.

## Scope
1. `api/src/lib/researcher-email.ts`: plain-text templates for approved and rejected. The rejected template covers each resubmission option ("you can edit your application and resubmit", "you can apply again from <date>", "you can't submit further applications") and includes the reviewer's message only if one was given. Never the internal note. Each links to `https://<domain>/researcher`.
2. Send after the decision is recorded (T-018), through SES `SendEmail` with the existing configuration set and from-address. A send failure is logged and doesn't undo the decision; the reviewer sees "decision saved; email not sent".
3. IAM: `ses:SendEmail` on the domain identity and configuration set only.
4. Tests: each template's text, the message included only when present, the internal note never included, and a send failure not failing the decision.

## Acceptance criteria
- [ ] Emails as above, with tests.
- [ ] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test
tools/ci.sh
```

## Follow-ups
-

## Progress log
