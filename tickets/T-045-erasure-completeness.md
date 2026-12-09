---
id: T-045
title: Erase deleted users from metadata and reviewer decisions
milestone: M7 Follow-ups
status: todo
depends: []
size: M
model: opus
human_input: none
---
# T-045: Erase deleted users from metadata and reviewer decisions

## Goal
Deleting an account removes the person from every place their `sub` is stored, as decided in `docs/design/authorization.md` §11 decision 6 ("account deletion erases the person from every store"), including fields written by them as an admin or reviewer.

## Background
Follow-ups from T-010, T-017 and T-018:
- `createdBy`/`grantedBy`/`updatedBy` on `PERM#`, `ROLE#…/PERM#`, `USER#…/PERM#`, `ROUTE#` and `FLAG#` items in `AuthzTable` still hold a deleted admin's `sub`.
- `reviewerSub` on researcher decision items (`APP#…#D#<at>`) in other users' partitions still holds a deleted reviewer's `sub` (`docs/design/researcher-applications.md` §6 says they're pseudonymized).
- `docs/design/authorization.md` §5 says only the admin function writes `AuthzTable`, but the auth function now has narrow erasure rights (`api.yaml`).

## Scope
1. **Find without scanning:** add sparse GSIs (or reuse an existing one) so the eraser can query items by `createdBy`/`grantedBy`/`updatedBy` (for example a single `by` attribute written alongside them, back-filled by a one-off step in `deploy.py`, or one index per attribute) and by `reviewerSub` on the applications table. Choose the simplest option and record the choice in the design docs.
2. **Erase:** extend the account eraser (`api/src/lib/erasure.ts`) with erasers that rewrite those attributes to the user's existing `deleted-user-<id>` pseudonym (the same id as their audit entries). Keep the eraser order rule (privileges first).
3. **IAM:** least privilege only (CLAUDE.md rule 3). `AuthRole` gets `Query` on the new indexes and `UpdateItem` limited by `dynamodb:Attributes` to the attributes it rewrites. No `Scan`, no `*`. If this can't be done without widening a policy, stop and set the ticket to `blocked` with the reason.
4. **Tests:** each attribute rewritten; nothing else on the items changes; failure paths (a missing index result, a conditional-check failure) leave the erasure retryable; IAM conditions are covered by the template tests that exist for T-010's rights.
5. **Docs:** `authorization.md` §5 and §5.1 describe the auth function's erasure rights and the new indexes; `researcher-applications.md` §6 says how reviewer pseudonymization is done; `infrastructure/README.md` covers any new deploy step (rule 6).

## Out of scope
- The eventual-consistency gap for entries written moments before erasure (T-010 follow-up, accepted).
- Deploying (rule 2): the log lists the deploy and any back-fill step the human must run.

## Acceptance criteria
- [ ] A deleted admin's or reviewer's `sub` no longer appears in any `AuthzTable` metadata attribute or decision item (tests).
- [ ] IAM stays least-privilege; design docs and README updated.
- [ ] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test
tools/ci.sh
```

## Follow-ups
-

## Progress log
