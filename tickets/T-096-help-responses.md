---
id: T-096
title: Help: responding, the Observation License, uploading
milestone: M12 Help and keyboard
status: done
depends: [T-075, T-076, T-087]
size: M
model: sonnet
human_input: none
---
# T-096: Help: responding, the Observation License, uploading

## Goal
The new response screens explain themselves with tips and articles, and have tested tab order.

## Background
Help design: `docs/design/help.md` (§3 tips, §4 articles and access, §5 keyboard). Feature design: `docs/design/request-responses.md`. Articles carry the feature's flag and permission in `access`, so they stay hidden while the feature is dark.

## Scope
1. Articles: Responding to a request (flow), The Observation License in plain words (link to the full text; not a substitute), File headers and your location, Uploading (zip vs organized frames, categories and groups, resuming, quotas), Submitting and comments, What researchers see, Retention. Glossary and tips: bias, dark, flat, dark-flat, light/science frame, FITS, XISF, SER, multipart, quota.
2. `routes` on each article for new response, license step, uploaders, review, response pages for observer and researcher.
3. Tab order and axe: `expectTabOrder` and `expectNoAxeViolations` on each of those screens' main states; fix order where needed.
4. Tests: articles hidden without the feature's flag or permission; tip keys exist.

## Out of scope
- Changing the feature's behaviour (record as follow-ups).

## Acceptance criteria
- [x] Scope 1–4.
- [x] `npm --prefix site run lint:css` passes.
- [x] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix site test
npm --prefix site run lint:css
tools/ci.sh
```

## Follow-ups
- T-077 (apply the approved license text) should add a page or anchor with the full Observation License; the help article links to `/terms#science-requests` until then.
- Human review (T-092) should check the eight new articles' wording against the final license, e.g. "the researcher can obtain copies later".

## Progress log

- 2026-12-10: Resumed an interrupted run (the worktree held nothing yet). Added eight articles in area "Responding and uploading" (responding, Observation License in plain words, file headers and location, uploading, submitting and comments, what researchers see, retention; and, for researchers, reading responses), registered with `routes` (`/requests/committed`, `/responses`, `/responses/:id`, `/requests/:id/responses`) and `access` (responses flag plus observer or `requests:create`). Added 17 glossary entries (bias, dark, flat, dark-flat, light frame, FITS, XISF, SER, multipart, quota, group, master frames, upload mode, Observation License, file headers, night, mark received) and tips in the new-response dialog, license step, uploaders, review and the researcher page. New tests: `site/src/responses/keyboard.test.tsx` (tab order and axe on My responses, new response dialog, license step, frames and zip uploaders, submitted page, researcher list and page) and `site/src/help/responses-help.test.tsx` (access, search, routes, tip keys). No tab-order fixes were needed. Verified: `npm --prefix site test` (471 passed), `npm --prefix site run lint:css`, `tools/ci.sh` (CI OK). Deviation: the license article links to `/terms#science-requests`, since no page shows the full text outside the license step yet (see Follow-ups).
