---
id: T-094
title: Help: finding and committing to requests
milestone: M12 Help and keyboard
status: todo
depends: [T-066, T-087]
size: M
model: sonnet
human_input: none
---
# T-094: Help: finding and committing to requests

## Goal
The Find requests screens explain themselves with tips and articles, and have tested tab order.

## Background
Help design: `docs/design/help.md` (§3 tips, §4 articles and access, §5 keyboard). Feature design: `docs/design/science-requests.md`. Articles carry the feature's flag and permission in `access`, so they stay hidden while the feature is dark.

## Scope
1. Articles: Finding requests (match, matches-if, not possible; fixing unknowns), Committing (what the researcher sees: name, train summary, location to ~1°), Science cases (one paragraph each). Glossary and tips: each requirement key's meaning, hard vs preferred, visibility, windows/campaign/asap, occultation path.
2. `routes` on each article for Find requests, request detail and checklist, commit dialog, My commitments.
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
