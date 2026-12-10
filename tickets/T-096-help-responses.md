---
id: T-096
title: Help: responding, the Observation License, uploading
milestone: M12 Help and keyboard
status: todo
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
- [ ] Scope 1–4.
- [ ] `npm --prefix site run lint:css` passes.
- [ ] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix site test
npm --prefix site run lint:css
tools/ci.sh
```

## Follow-ups
-

## Progress log
