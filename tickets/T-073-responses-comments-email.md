---
id: T-073
title: Response comments and email notifications
milestone: M10 Request responses
status: done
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
- [x] Scope 1–4.
- [x] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test
tools/ci.sh
```

## Follow-ups
- T-075/T-076: the emails link to `/responses/<id>` (`api/src/lib/response-email.ts`); the UI tickets must serve or redirect that route.
- The analysis-ready and retention-warning emails (design §7) belong to the analysis and sweep tickets; `sendEmail` and the mailer wiring are reusable.

## Progress log

### 2026-12-10 — done
The earlier run left no work on the branch; built from scratch. Dependency T-072 is `done`.

Done:
- **Routes** (`api/src/handlers/responses.ts`, flag `responses`, JWE authorizer, route map `authenticated`; access decided in code): `GET`/`POST /api/responses/{id}/comments` and `DELETE …/comments/{cid}`. Only the response's observer (observer permission) and the request's owner (requests:create, once submitted) are parties; anyone else gets 404 (403 without any relevant permission). Plain text, trimmed, control characters dropped, 1–4000 characters, unknown fields refused, 32 KiB body; comments only on a submitted, not removed response (409 otherwise); thread capped at 500. Views carry role, `mine`, text and time, never a sub. Comment id `<13-digit ms>-<uuid>`; item `CMT#<key>#<ms>#<uuid>`.
- **Delete**: the author within 15 minutes (inclusive; later → 403 `window_closed`); an admin with `requests:moderate` any comment at any time, in one transaction with an audit entry (`response.comment.delete`; no text in it); another party's comment → 403.
- **Emails** (`api/src/lib/response-email.ts`, existing `sendEmail`/SES path): to the request owner on submit; to the other party on a comment, at most one per response per recipient per hour, claimed by a conditional update of `notifiedObserverAt`/`notifiedResearcherAt` on the response item (so concurrent comments send one). Link only (`<site>/responses/<id>`): no file names, comment text or names. A send failure or missing address never fails the request; only the error name is logged. `ResponsesFunction` already had the env, profile read and `ses:SendEmail` from T-072; no IAM change for it.
- **Erasure**: the observer's comments on kept responses keep their text, `authorSub` → the same pseudonym (PartiQL UPDATE, before the response's own rewrite so a retry still finds it). New `ErasureCommentsRewrite` statement in `AuthRole` (`PartiQLUpdate`, `REQ#*`, attributes `[pk, sk, authorSub]`, `Null` check). Researchers' erasure already deletes comments with the responses.
- **Infra/docs**: three routes in `api.yaml`; `deploy.py` bootstrap seeds them as `authenticated`; `infrastructure/README.md` in step.

Tests: `responses.test.ts` (+13: submit email, failing mail, thread read/write, third parties on every comment route, draft/removed, length/type validation, delete window at exactly 15 min, moderator delete audited, email contents carry no text/names/files, rate limit incl. the hour boundary, other response and concurrency, missing address, thread cap); `erasure.test.ts` (comments pseudonymized/other party untouched, fixture and order checks); `iam-template.test.ts`, `test_api_iam.py`, `test_deploy_bootstrap.py` for the new statement and routes. Changed existing checks (rule 5), with reason: the route-list test now includes the comment routes; the erasure key-list assertion gains the kept comments; the fake DB learned `<=` on strings and parenthesised OR.

Verification: `npm --prefix api test` pass; `tools/ci.sh`: CI OK.

Nothing deployed, no AWS used. To deploy (T-078, human): `python3 infrastructure/deploy.py api --review` (new routes and the `ErasureCommentsRewrite` statement), deploy, then `authz-bootstrap` so the route map holds the comment routes; flag stays off until T-078.
