---
id: T-095
title: Help: creating requests, templates and requirements; admin Requests tab
milestone: M12 Help and keyboard
status: todo
depends: [T-065, T-067, T-087]
size: M
model: sonnet
human_input: none
---
# T-095: Help: creating requests, templates and requirements; admin Requests tab

## Goal
The My requests screens explain themselves with tips and articles, and have tested tab order.

## Background
Help design: `docs/design/help.md` (§3 tips, §4 articles and access, §5 keyboard). Feature design: `docs/design/science-requests.md`. Articles carry the feature's flag and permission in `access`, so they stay hidden while the feature is dark.

## Scope
1. Articles: Creating a request (wizard steps, templates, choosing requirements and strengths, time modes, observing constraints, occultation paths, lifecycle and limits, editing a published request), Credit policies, Reviewing commitments; admin-only: Moderating requests. Glossary and tips on every wizard field.
2. `routes` on each article for My requests, the wizard steps, commitments view, Admin → Requests.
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
