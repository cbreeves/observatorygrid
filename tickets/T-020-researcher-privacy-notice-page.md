---
id: T-020
title: Researcher Privacy Notice page and general policy row (draft)
milestone: M3 Researchers
status: done
depends: [T-000]
size: S
model: sonnet
human_input: none
---
# T-020: Researcher Privacy Notice page and general policy row (draft)

## Goal
A versioned Researcher Privacy Notice at `/privacy/researchers`, and a row in the general Privacy Policy pointing to it. Both are marked as drafts until you approve them (T-023).

## Background
Design: `docs/design/researcher-applications.md` §9 (the notice's eight points; write them as plain, specific prose in the style of `site/src/legal/Privacy.tsx`) and §9.1 (the no-directory rule, which the notice must state plainly). The 👁 field list is in §2.

## Scope
1. `site/src/legal/researcherNotice.ts`: `RESEARCHER_NOTICE = { version: '2026-12-draft', effective: ... }`.
2. `site/src/legal/ResearcherPrivacy.tsx`, route `/privacy/researchers`. It covers all eight points of §9, and lists the 👁 fields and the reviewers-only fields by name. It says plainly that there is no directory or search, and that observers see your details only when reviewing a request you sent them. It shows a visible "Draft, not yet in effect" banner while the version ends in `-draft`.
3. `site/src/legal/Privacy.tsx`: the row from §9 in "What we collect", linking to the notice. Do **not** bump `LEGAL.effective`; that happens on approval (T-023).
4. Links: the footer next to Privacy and Terms, if the footer has legal links.
5. Tests: the page renders, lists every 👁 field and every reviewers-only field from §2, and shows the draft banner for a `-draft` version.

## Out of scope
Approval and the final version id (T-023), and the form (T-021).

## Acceptance criteria
- [x] Notice page and policy row as above, marked draft.
- [x] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix site test
tools/ci.sh
```

## Follow-ups
-

## Progress log

### 2026-12-09
- Added `site/src/legal/researcherNotice.ts` (version `2026-12-draft`, `effective: null`, the 👁 and reviewers-only field lists), `ResearcherPrivacy.tsx` (all eight §9 points, no-directory statement, draft banner while version ends in `-draft`), route `/privacy/researchers`, the policy row in `Privacy.tsx` (`LEGAL.effective` not bumped), and a "Researcher privacy" footer link.
- Deviation: added `/privacy/researchers` to the usage page allow-lists (`api/src/lib/usage-pages.ts`, `site/src/usage/beacon.ts`), which an existing test requires for every App route.
- Tests: `ResearcherPrivacy.test.tsx` (renders, every field listed, banner shown only for `-draft`).
- Verify: `tools/ci.sh` → CI OK (includes site tests). Note `npm --prefix site test` alone needs `source tools/env.sh` / installed deps; it ran via ci.sh.
