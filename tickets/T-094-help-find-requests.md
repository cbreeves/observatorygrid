---
id: T-094
title: Help: finding and committing to requests
milestone: M12 Help and keyboard
status: done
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
-

## Progress log

### 2026-12-10 (Claude Sonnet 5.5)
- Earlier interrupted run had left no changes; started from the ticket.
- Articles (`site/src/help/articles/`, registered in `help/index.ts`, access = `requests` flag + `observer` permission, so hidden while dark): `finding-requests` (outcomes, checklist, fixing unknowns, who the researcher is), `committing-to-requests` (dialog, what the researcher sees: name, train summary, location to ~1°, credit, re-check, My commitments), `science-cases` (one paragraph per case), `request-requirements` (hard/preferred, visibility, windows/campaign/asap, occultation path, each requirement line).
- `routes`: `/requests`, `/requests/:id` (the commit dialog and checklist live on it), `/requests/committed`. `articlesForRoute` now understands `:param` segments; a pattern never claims a path another article lists literally (`/requests/committed`).
- Glossary: 35 new entries (`req-<key>` for every registry key, time modes, outcomes, pair, commitment, shared data, rounded location, hard/preferred, needs-recheck). Tips added to the Find requests group headings, request detail (Time, Your commitment, Checklist), every checklist line and its "(preferred)" mark, the commit dialog and My commitments.
- Fix found by axe: My commitments used `h3` directly under the `h1`; now `h2`. Group headings on Find requests put their id on an inner span so section names exclude the tip.
- Tests: `help/content.test.tsx` (hidden without flag, permission or help flag; route mapping; every requirement key, time mode and tip key exists; one paragraph per science case; the `requests` directory is now scanned for tip keys); `requests/requests.test.tsx` `expectTabOrder` and `expectNoAxeViolations` on Find requests, request detail with checklist, the commit dialog, and My commitments. An existing heading assertion was adapted to ignore the tip text (not loosened otherwise).
- Verify: `npm --prefix site test` pass; `npm --prefix site run lint:css` pass; `tools/ci.sh` CI OK.
- Article text is a draft for the human review in T-092 before the `help` flag goes on.
