---
id: T-076
title: Researcher UI: responses, file tree, license record, received; admin removal
milestone: M10 Request responses
status: todo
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
- [ ] Scope 1–4.
- [ ] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix site test
tools/ci.sh
```

## Follow-ups
-

## Progress log
