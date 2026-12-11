---
id: T-142
title: Bound the expiry sweep's retention pass; scheduled flush of inbox notifications
milestone: M17 Follow-ups and hardening
status: todo
depends: []
size: M
model: opus
human_input: none
---
# T-142: Bound the expiry sweep's retention pass; scheduled flush of inbox notifications

## Goal
Two scheduled jobs that don't scale or wait too long are fixed.

## Background
Sources: T-074 #2, T-109 #2. Read the full text of each source follow-up in that ticket's `## Follow-ups` section before starting.
- The requests expiry sweep's self-healing pass reads every ended request daily and filters `retentionSetAt` in code (`requests.ts`).
- A debounced inbox notification count waits until another message arrives.

## Scope
1. Bound the sweep: a sparse "retention pending" index or a `FilterExpression`, with tests at scale (many ended requests).
2. A scheduled flush (EventBridge Scheduler → a small sender, or the existing function on a schedule) that sends a pending notification count after the debounce window; least-privilege IAM; tests.
3. Template, `deploy.py` and `infrastructure/README.md` updated (rule 6).

## Out of scope
- Anything not listed above: put it under Follow-ups.

## Acceptance criteria
- [ ] Sweep bounded; pending notifications flushed; tests; `tools/ci.sh` passes.

## Verify
```bash
python3 infrastructure/deploy.py lint
npm --prefix api test
tools/ci.sh
```

## Follow-ups
-

## Progress log
