---
id: T-072
title: Responses API: create, license, uploads, submit, researcher access, moderation, erasers, flag
milestone: M10 Request responses
status: todo
depends: [T-064, T-070, T-071]
size: L
model: opus
human_input: none
---
# T-072: Responses API: create, license, uploads, submit, researcher access, moderation, erasers, flag

## Goal
Observers create responses to their commitments, accept the license, upload directly to S3 within quotas, and submit; request owners list submitted responses (no downloads: deferred to a pay-per-use design, `docs/design/frame-analysis.md` §2 decision 6); admins can remove them; account erasure handles responses; all behind the `responses` flag.

## Background
Design: `docs/design/request-responses.md` §3–§5, §8, §10; decisions in §2. Shared code from T-070, storage from T-071, commitments from T-064 (replace its `responses` count). Authorization failure paths need tests (CLAUDE.md rule 3). Tests stub S3, KMS, SES and DynamoDB clients; nothing calls AWS.

## Scope
1. Flag `responses` in `api/src/lib/flags.ts` (`removeWith: 'T-078'`); bootstrap seeds the routes.
2. Routes of §10 except comments (T-073): create (only for the caller's own active commitment), get/update/delete (before submit), license acceptance (version must equal `observationLicense.version`; records version, time, grantees snapshot from the owner's approved application), uploads (single presigned PUT ≤ 100 MB with exact `Content-Length`; multipart create/parts/list-parts/complete/abort), file delete, submit (`canSubmit` from T-070 using stored inspection results; refused while reservations are open), researcher list and `received` (sets `receivedAt`; no download or script routes), moderation remove (audited).
3. **Quotas:** reserve on upload start with a conditional update on `OBS#<sub>/QUOTA` and the response totals; settle on complete after `HeadObject` (delete and refuse oversize or over-quota objects); release on abort. Tests for concurrent reservations.
4. **Statuses** include `analyzing`, `analyzed`, `analysis-failed`, `archived` (set by T-082/T-083); submit only sets `submitted` here (T-082 adds starting the analysis).
5. **Commitment** `responses` count maintained on submit.
6. **Erasers** in `eraseUser`: observer (delete unsubmitted responses and their objects; pseudonymize `observerSub`/`observerName` on submitted ones; delete the quota item); researcher (when their requests are deleted, delete those requests' responses, files and items). Never log keys or names.
7. **Tests:** flag off → 404; non-observer, other observer, other researcher, signed-out → 403/404 on every route; upload before license refused; license version mismatch refused; mode switch deletes files; submit freezes (later uploads/deletes refused); presigned upload URLs carry the right bucket, key prefix and expiry; no route returns a download URL; quota boundaries; erasers; moderation audited.

## Out of scope
- Comments and emails (T-073), inspection and the retention sweep (T-074), UI (T-075, T-076).
- The account-deletion UI action (design §11).

## Acceptance criteria
- [ ] Scope 1–7 with tests.
- [ ] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test
tools/ci.sh
```

## Follow-ups
-

## Progress log
