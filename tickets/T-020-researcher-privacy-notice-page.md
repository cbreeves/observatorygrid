---
id: T-020
title: Researcher Privacy Notice page and general policy row (draft)
milestone: M3 Researchers
status: todo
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
- [ ] Notice page and policy row as above, marked draft.
- [ ] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix site test
tools/ci.sh
```

## Follow-ups
-

## Progress log
