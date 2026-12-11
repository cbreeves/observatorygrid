---
id: T-124
title: Responses API hardening: missing-object 403, deleting requests with responses, caps, quota recompute
milestone: M17 Follow-ups and hardening
status: todo
depends: []
size: M
model: opus
human_input: none
---
# T-124: Responses API hardening: missing-object 403, deleting requests with responses, caps, quota recompute

## Goal
Fix four gaps in the responses API that fail safe today but give wrong answers or leave debris.

## Background
Sources: T-071 #2 (the `s3:ListBucket` part), T-072 #1, T-072 #3, T-072 #5 (the quota part). Read the full text of each source follow-up in that ticket's `## Follow-ups` section before starting.
- `ResponsesRole` can read objects but has no `s3:ListBucket`, so `HeadObject` on a missing object answers 403, and `sizeOnS3` (`api/src/handlers/responses.ts`) turns it into a 500 instead of a 409 `upload_incomplete`.
- Deleting a draft request (`DELETE /api/requests/{id}`) deletes commitments but not responses made while it was published; their items and objects would be orphaned.
- There is no cap on responses per commitment or files per response.
- A lost quota release (counter update failing after an item delete) is never repaired.

## Scope
1. Grant `s3:ListBucket` on the observations bucket to `ResponsesRole`, with an `s3:prefix` condition limited to `responses/*` (least privilege, rule 3; comment why), and map a missing object to 409 `upload_incomplete`. Test the failure path.
2. Deleting a request that has responses: refuse it with a clear 409 (simplest, and keeps RequestsRole out of the responses data) unless the design documents say otherwise; update the site to show the reason.
3. Caps: add limits for responses per commitment and files per response in `shared/responses/model.ts` (propose values in the ticket log, e.g. 20 responses and 10,000 files), enforced by the API with tests and shown in the UI.
4. The retention sweep (or a small repair step) recomputes `OBS#<sub>/QUOTA` from the observer's file items and corrects drift; tests with a deliberately wrong counter.
5. Update `docs/design/request-responses.md` and the deploy docs if IAM changes (rule 6).

## Out of scope
- Anything not listed above: put it under Follow-ups.

## Acceptance criteria
- [ ] A missing upload gives 409, not 500.
- [ ] A request with responses can't be deleted into orphans.
- [ ] Caps enforced and tested.
- [ ] Quota drift is repaired.
- [ ] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test
tools/ci.sh
```

## Follow-ups
-

## Progress log
