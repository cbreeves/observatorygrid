---
id: T-145
title: Tell observers before their files are deleted at retention
milestone: M17 Follow-ups and hardening
status: todo
depends: []
size: M
model: opus
human_input: none
---
# T-145: Tell observers before their files are deleted at retention

## Goal
Observers are told, in the UI and by email, when their response files will be deleted at the end of retention.

## Background
Source: T-074 #5. Decided by the human (2026-12-10). Today the retention warning goes to the request's owner only (`docs/design/request-responses.md` §7). Read the full text of each source follow-up in that ticket's `## Follow-ups` section before starting.

## Scope
1. Design it first in `request-responses.md` §7: when the observer is told (the same lead time as the researcher's warning), what the email says (link only, no file names), and what the UI shows (the deletion date on the response and in My responses).
2. Implement the email in the retention sweep (respecting the observer's email preferences, if any) and the UI dates; least-privilege IAM for any new read (rule 3).
3. If the Privacy Policy or Terms need a change for the new email, set `blocked` with the proposed wording for the human.
4. Tests: warning sent once, at the right time, to the right person; nothing after erasure.

## Out of scope
- Anything not listed above: put it under Follow-ups.

## Acceptance criteria
- [ ] Observers see the date and get the warning email; tests; `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test && npm --prefix site test -- --run
tools/ci.sh
```

## Follow-ups
-

## Progress log
