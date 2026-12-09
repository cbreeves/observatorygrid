---
id: T-073
title: Response comments and email notifications
milestone: M10 Request responses
status: todo
depends: [T-072]
size: M
model: sonnet
human_input: none
---
# T-073: Response comments and email notifications

## Goal
Observer and researcher discuss a response in a thread, and are emailed (without content) when there is something new.

## Background
Design: `docs/design/request-responses.md` §7. Email sending follows the existing SES transactional path (researcher decision emails, T-019).

## Scope
1. `GET`/`POST /api/responses/{id}/comments`, `DELETE …/comments/{cid}` (author within 15 minutes; admins with `requests:moderate` any time, audited). Plain text ≤ 4000; both parties only (request owner, response owner).
2. Emails: researcher on submit; the other party on a new comment, at most one per response per recipient per hour (tracked on the response item); emails contain a link only, no file names or comment text.
3. Erasers: a deleted observer's comments keep their text with the author pseudonymized (as T-072).
4. Tests: access (third parties 403/404), length, delete window, rate limit, email contents carry no comment text.

## Out of scope
- UI (T-075, T-076).

## Acceptance criteria
- [ ] Scope 1–4.
- [ ] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test
tools/ci.sh
```

## Follow-ups
-

## Progress log
