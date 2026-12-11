---
id: T-078
title: Deploy responses and check (human)
milestone: M10 Request responses
status: todo
depends: [T-074, T-075, T-076, T-077, T-068]
size: S
human_input: required
---
# T-078: Deploy responses and check (human)

## Goal
Responses are live: an observer uploads and submits licensed imagery, the researcher sees it (downloads come later), and the privacy and security rules hold.

## Background
Design: `docs/design/request-responses.md`. Ships dark behind `responses`. Needs the T-068 researcher and observer test accounts and a committed request. Use small synthetic or your own test frames only.

## Scope
1. Deploy: `python3 infrastructure/deploy.py api --review` (look at `ObservationsBucket` public-access block, CORS origin, TLS policy, the KMS key policy, the three roles limited to `responses/*`), then `api`, `authz-bootstrap --admin-email <you>`, `site`.
2. Flag off: no response UI; the routes 404.
3. Turn `responses` on for the two test accounts, then:
   - [ ] Observer: New response → license step shows full text, grantees and the header warning; uploading before accepting is impossible.
   - [ ] Frames mode: upload a bias, a dark and a light frame (one > 100 MB to use multipart); interrupt the network mid-upload and resume.
   - [ ] A frame whose header has `SITELAT` shows the location warning; a dark with `IMAGETYP=Light` shows a mismatch.
   - [ ] A zip containing a `.exe` can't be submitted.
   - [ ] Submit; the researcher gets an email (link only).
   - [ ] Researcher: file tree with inspection results and the license record; no download controls.
   - [ ] Comments both ways; the email rate limit holds.
   - [ ] Another observer and a signed-out browser get 403/404 on the response.
   - [ ] In the console: the bucket has no public access; objects are SSE-KMS with the observations key; `ResponsesTable` holds no coordinates or header values.
   - [ ] Admin removes a response's files with a reason; the audit log shows it.
   - [ ] In a real browser, keyboard only: each uploader's file picker can be reached and opened, with a visible focus ring (the hidden file inputs, T-075).
   - [ ] Delete the observer test account: the researcher still sees the submitted response with the name pseudonymized; an unsubmitted one is gone.
4. Record the results below, then `tools/tickets/tickets.py set T-078 done`.

## Out of scope
- The account-deletion action (design §11).

## Acceptance criteria
- [ ] All checks pass.

## Verify
```bash
# see Scope
```

## Follow-ups
-

## Progress log
