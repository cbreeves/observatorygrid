---
id: T-076
title: Researcher UI: responses, file tree, license record, received; admin removal
milestone: M10 Request responses
status: done
depends: [T-072, T-073, T-065, T-067]
size: M
model: sonnet
human_input: none
---
# T-076: Researcher UI: responses, file tree, license record, received; admin removal

## Goal
Researchers review submitted responses to their requests, see files and inspection results (no downloads yet: pay-per-use later), see the license record, comment, and mark received; admins can remove a response.

## Background
Design: `docs/design/request-responses.md` §5, §7, §8 (moderation). UI rules: `docs/design/ui.md`.

## Scope
1. In the request's view (T-065): Responses list (observer name, night, train key numbers, region, files, size, status).
2. Response page: file tree by category/group with inspection summaries and warnings, the license record (version, date, grantees, link to the text), comments thread, **Mark received**.
3. Admin → Requests tab (T-067): a request's responses with metadata; **Remove files** with a reason (no file download for admins).
4. Tests: researcher sees only own requests' submitted responses; no download controls exist; admin remove dialog requires a reason.

## Out of scope
- Observer views (T-075).

## Acceptance criteria
- [x] Scope 1–4.
- [x] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix site test
tools/ci.sh
```

## Follow-ups
- The frame-analysis results table (design §5) is not on the response page; it belongs with the analysis UI ticket.
- T-077 should replace the inline license text (`<details>` on the response page) with a link to the approved license page.
- Count `/requests/:id/responses` and `/responses/:id` as usage pages only if wanted (ids make them unfit as they are, like the other `:id` routes).

## Progress log

### 2026-12-10
- The earlier interrupted run left nothing in the worktree, so this started from the ticket.
- Researcher: `/requests/:id/responses` (list: observer, night, equipment, region, files, size, status, received) and `/responses/:id` (file tree by category and group with inspection summaries and warnings, license record with the text of its version, comment thread as plain text, **Mark received**), linked from My requests. No download control exists. Code in `site/src/responses/`.
- Admin Requests tab: a **Responses** button per request (inline panel: metadata only) and **Remove files** with a required reason (`POST /api/responses/{id}/remove`).
- Both are behind the `responses` flag through two new registry entries (`request-responses`, `admin.responses`, new nav place `route` that no renderer shows).
- Deviation: the API had no way for an admin to list a request's responses, so I added `GET /api/admin/requests/{id}/responses` (metadata only, submitted and removed responses; `/api/admin` so the route map requires `admin` too). Updated `api.yaml`, `infrastructure/README.md` and `tests/python/test_deploy_bootstrap.py` (`MODERATION_ROUTES`); `deploy.py` needed no change (it takes the admin routes from the template). The route is new in the template, so the human must redeploy the API stack and re-run the bootstrap's route map step for it to work.
- `site/src/usage/beacon.test.tsx`: the two new routes are in `NOT_COUNTED`, as the other flagged `:id` routes (not a loosened check: they are not counted pages).
- Tests: `site/src/responses/responses.test.tsx` (own-request list only, no download controls, text-only comments, mark received, removed state, flag access), admin tests in `requests-tab.test.tsx` (reason required, metadata only), API test for the moderation list.
- Verification: `npm --prefix site test` 429 passed; `npm --prefix api test` 790 passed; `tools/ci.sh` passed.
