---
id: T-023
title: Approve the Researcher Privacy Notice and policy row (human)
milestone: M3 Researchers
status: done
depends: [T-020]
size: S
human_input: required
---
# T-023: Approve the Researcher Privacy Notice and policy row (human)

## Goal
The Researcher Privacy Notice and the general policy's new row say what you intend, and carry a real version and effective date.

## Background
Design: `docs/design/researcher-applications.md` §9 and §9.1. The draft is from T-020.

## Scope
1. Read `/privacy/researchers` and the new row in `/privacy` (`npm --prefix site run dev`). Edit the wording yourself, or tell Claude what to change.
2. When approved:
   - set `RESEARCHER_NOTICE.version` to a final id (e.g. `2026-12-01`) and its effective date, which removes the draft banner, and makes the general policy's "Researcher application" row and the footer's "Researcher privacy" link appear (they are hidden while the version ends in `-draft`);
   - bump `LEGAL.effective` for the general policy;
   - set the API stack's `ResearcherNoticeVersion` parameter default (from T-017) to the same id.
3. Commit, then `tools/tickets/tickets.py set T-023 done`.

## Acceptance criteria
- [ ] Wording approved; versions and dates set in the site and the API template.

## Follow-ups
-

## Progress log
