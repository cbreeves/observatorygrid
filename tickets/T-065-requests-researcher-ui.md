---
id: T-065
title: Researcher UI: My requests, the template wizard, commitments
milestone: M9 Science requests
status: todo
depends: [T-064]
size: L
model: sonnet
human_input: none
---
# T-065: Researcher UI: My requests, the template wizard, commitments

## Goal
Researchers create requests through a science-case wizard that asks only what matters, manage them through their lifecycle, and see who committed with what.

## Background
Design: `docs/design/science-requests.md` §3 (fields), §4 (templates), §9 (UI). Templates and validation from `shared/requests` (T-062); API from T-063/T-064. Use the `site/src/ui` primitives and page widths (`docs/design/ui.md`).

## Scope
1. **Navigation:** left-nav **My requests** → `/requests/mine`, `access: { feature: 'requests', permission: 'requests:create' }`; route gated the same way.
2. **List:** the researcher's requests (title, science case, status, windows, commitments count / wanted), with actions per status (edit, publish, close, cancel, delete draft); an unpublished-by-admin request shows the reason.
3. **Wizard** (`/requests/new`, `/requests/{id}/edit`): science case (cards with one-line descriptions) → basics (title, summary, program, credit, external report destination and format notes (no data terms: every request uses the Observation License, `docs/design/request-responses.md`), report-by, observers wanted, priority) → targets (table; add/edit with RA/Dec in degrees or sexagesimal input, magnitude range, motion, links) → time (mode-specific fields and observing constraints) → requirements (the template's requirements with defaults, each with a hard/preferred toggle and help text; "Add requirement" for any other key) → review (everything, with validation errors linked to their step) → save draft / publish. Occultation path: paste lat/lon pairs (one per line) plus half-width.
4. **Editing a published request** shows the confirmation that commitments will be asked to re-check.
5. **Commitments view** per request: name, train summary (key numbers), region (rounded location), window, status, responses count (the responses view itself is T-076).
6. **Tests:** each template shows its requirements and defaults; toggling strength; validation errors per step; publish flow; the published-edit confirmation; commitments table renders the shared fields only.

## Out of scope
- Observer UI (T-066), admin tab (T-067).

## Acceptance criteria
- [ ] Scope 1–5 work with the tests in Scope 6; `lint:css` passes.
- [ ] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix site run lint:css
npm --prefix site test
tools/ci.sh
```

## Follow-ups
-

## Progress log
