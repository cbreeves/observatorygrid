---
id: T-095
title: Help: creating requests, templates and requirements; admin Requests tab
milestone: M12 Help and keyboard
status: done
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
- Articles are drafted for the human's review before the `help` flag goes on (T-092); their claims about limits and behaviour were checked against the wizard and `api/src/handlers/requests.ts`.
- The wizard's step-error summary and the requirements step could offer a "jump to requirement" link; not needed for keyboard order.

## Progress log

### 2026-12-10 (resumed run)
- Worktree held no earlier work, so started from the ticket. Added four articles (`creating-a-request`, `credit-policies`, `reviewing-commitments`, admin `admin-moderating-requests`) with access `requests` flag + `requests:create` (or `requests:moderate` for the admin one), registered in `site/src/help/index.ts`. Templates, requirements and strengths, time modes, observing constraints, occultation paths, lifecycle/limits and editing a published request are sections of `creating-a-request`.
- Routes: `articlesForRoute` now also matches `:param` segments (one segment each), so `/requests/:id/edit` and `/requests/:id/commitments` get their articles; also `/requests/mine`, `/requests/new`, `/admin`.
- Glossary: 25 new terms; `tip=` on the wizard's fields (title, summary, credit, external report, observers wanted, priority, coordinates, time mode, windows, continuous coverage, cadence, nights, altitude, airmass, darkness, Moon, path, half-width, uncertainty, region), on each requirement's strength, and on the admin unpublish reason.
- Keyboard/axe: new `requests/keyboard.test.tsx` (My requests, every wizard step in valid and problem states, commitments) and two tests in `admin/requests-tab.test.tsx`. One fix found: for the Filters requirement the wizard drew the Match select twice (duplicate id, extra tab stop); removed the second.
- Tests: `help/requests-help.test.tsx` (access by flag/permission, routes incl. id paths, hidden-from-search, tip keys); `content.test.tsx` now scans `requests/` for tip keys; `admin-help.test.tsx` list of Administration articles gained the new one (expected consequence, no check loosened).
- Environment: ran `npm ci` in `site/` and `shared/` (missing in this worktree).
- Verify: `npm --prefix site test` 387 passed; `lint:css` ok; `tools/ci.sh` CI OK.

### 2026-12-10 — merge with react-site-and-cloudformation (interactive session, human-approved test change)
- Conflicts in `site/src/help/`: `index.ts` keeps the base's `REQUESTS_ACCESS` (requests flag, `observer`) for the Find requests articles and adds `RESEARCHER_REQUESTS_ACCESS` (requests flag, `requests:create`) for `creating-a-request`, `credit-policies` and `reviewing-commitments`; `articlesForRoute` is the base's version (`:param` routes, literal paths win); `glossary.ts` keeps both sets of entries; `content.test.tsx` takes the base's directory list.
- **Test change (rule 5, approved by the human 2026-12-10):** `requests-help.test.tsx` "hidden articles are not searchable either" asserted that an observer's search for each query returns nothing. After the merge observers legitimately see the Find requests articles, one of which mentions co-authorship, so the empty-result assertion no longer tests visibility. It now asserts that none of the hidden articles (the researcher articles and the moderation article) appear in the results for the same queries, which is what the test is meant to prove.
- Verification: `tools/check.sh --area site` OK; `tools/ci.sh` CI OK.
