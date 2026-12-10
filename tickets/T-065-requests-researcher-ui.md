---
id: T-065
title: Researcher UI: My requests, the template wizard, commitments
milestone: M9 Science requests
status: done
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
- [x] Scope 1–5 work with the tests in Scope 6; `lint:css` passes.
- [x] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix site run lint:css
npm --prefix site test
tools/ci.sh
```

## Follow-ups
- Count the `/requests/*` pages in the usage beacon and API allow-list once the `requests` flag is released (T-068); `:id` routes need a pattern-only report. They are listed as not counted in `site/src/usage/beacon.test.tsx` for now.
- `GET /api/requests/mine` could include the commitment count per request; the list now makes one commitments call per non-draft request (at most 20).
- The wizard saves only a fully valid request (the API validates drafts completely); a partial-draft save would need a lenient draft endpoint.

## Progress log

### 2026-12-10 (sonnet)
The earlier run had left no changes, so this was built from scratch.
- Nav item `requests.mine` (left; `requests` flag + `requests:create`) and routes `/requests/mine`, `/requests/new`, `/requests/:id/edit`, `/requests/:id/commitments`, all behind the same `Gate` item.
- `site/src/requests/`: `MyRequestsPage` (status actions, delete/close/cancel confirmations, commitments count / wanted, admin unpublish reason), `RequestWizard` (science case cards → basics → targets table with RA/Dec degrees or sexagesimal → time modes + constraints + occultation path lines / region → requirements with defaults, hard/preferred radios, help text, Add requirement → review with errors linked to steps → save draft / publish; published edits show the re-check confirmation on the API's `confirm_required`), `CommitmentsPage` (name, train key numbers, region rounded to 1°, window, status, responses), `form.ts`/`coords.ts`/`view.ts` (form text ↔ `RequestInput`; checks use `validateRequest` from `shared/requests`), `styles/requests.css`.
- Tests: `site/src/requests/requests.test.tsx` (32): nav access, coordinate parsing, every template's requirements and defaults, strength toggling saved, add/remove requirement, validation per step and review links, occultation path, create + publish flow, refused publish keeps the draft, published-edit confirmation (confirm and cancel), list actions per status, delete confirm, commitments table shows shared fields only, axe on the requirements step.
- Verify: `npm --prefix site run lint:css` ok; `npm --prefix site test` 353 passed; `tools/ci.sh` CI OK.
- Deviations: added the four `/requests/*` routes to `NOT_COUNTED` in `site/src/usage/beacon.test.tsx` (same treatment as the other flagged pages, with a reason; see Follow-ups). Ran `npm --prefix shared ci` locally because the worktree lacked `shared/node_modules`.
