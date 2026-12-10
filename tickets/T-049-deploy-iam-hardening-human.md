---
id: T-049
title: Deploy and check the hardened MFA-read policy (human)
milestone: M7 Follow-ups
status: done
depends: [T-048]
size: S
human_input: required
---
# T-049: Deploy and check the hardened MFA-read policy (human)

## Goal
The tightened IAM policy is live, and you've confirmed the authorizer still reads MFA status while a read without a projection is denied.

## Background
T-048 changed `infrastructure/api.yaml`. Its progress log has the exact check commands.

## Scope
1. `python3 infrastructure/deploy.py api --review`, look at the change set, then `python3 infrastructure/deploy.py api`.
2. Check:
   - [X] Signing in as an admin and opening `/admin` works (the authorizer read MFA status).
   - [X] The denial check from T-048's log (a `GetItem` without a projection under the authorizer's role, for example with the IAM policy simulator) is denied.
3. Record the results below, then `tools/tickets/tickets.py set T-049 done`.

## Out of scope
- Any other deploy.

## Acceptance criteria
- [ ] Both checks pass.

## Verify
```bash
# see Scope
```

## Follow-ups
-

## Progress log
