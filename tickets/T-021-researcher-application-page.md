---
id: T-021
title: Site: researcher application page and form
milestone: M3 Researchers
status: done
depends: [T-017, T-007, T-020]
size: M
model: sonnet
human_input: none
---
# T-021: Site: researcher application page and form

## Goal
`/researcher` lets a signed-in user apply, see their status and any reviewer message, withdraw, and edit and resubmit when allowed. The form takes about five minutes and makes plain what observers will see.

## Background
Design: `docs/design/researcher-applications.md` §2 (form), §3 (states), §8 (`/researcher` states), §9 and §9.1. API from T-017; notice version from T-020 (`researcherNotice.ts`).

## Scope
1. Route `/researcher` (signed in; otherwise sign-in first) and a "Researcher status" line on the profile page.
2. **The form**, exactly as §2:
   - three sections, plus prefilled read-only name and email;
   - 👁 markers with a one-line legend ("Shown to observers reviewing your requests; never listed publicly");
   - character counts;
   - the independent-researcher rule;
   - ORCID format check;
   - the two required checkboxes, with the notice link (new tab) and version;
   - validation matching the API's rules (`api/src/lib/researcher-application.ts`; copy its rules into a shared test table);
   - the draft kept in component state only, nothing in browser storage. Leaving the page with unsaved input asks for confirmation.
3. **States:** every state in §8, each with its next step. The rejected states show the reviewer's message if any. The approved state shows a preview of exactly the 👁 fields, as an observer would see them in a request pop-up.
4. **Errors:** a 409 for an old notice version shows "The Researcher Privacy Notice has changed; please review it", with the form kept. Other errors are shown in place, and input is never lost.
5. **Look:** existing styles, keyboard usable, labels on every input, errors linked to their fields.
6. **Tests (Vitest):**
   - validation parity with the API's rules;
   - each state's rendering;
   - resubmit only when allowed;
   - the 409 path keeping input;
   - no browser storage access;
   - the 👁 preview lists exactly the §2 fields.

## Acceptance criteria
- [x] Page and form as above, with the tests in Scope 6.
- [x] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix site test
tools/ci.sh
```

## Follow-ups
- Add `/researcher` to the usage page allow-list (`api/src/lib/usage-pages.ts`) and `BEACON_ROUTES`; until then it is exempt from page counting like `/admin` (see `NOT_COUNTED` in `site/src/usage/beacon.test.tsx`).
- The form's rules are a copy of the API's; `rules.test.tsx` guards drift of lists and limits, not of the validation logic. A shared package would remove the copy.
- T-024 (deploy): once T-023 approves the notice (version no longer ends in `-draft`), the profile "Researcher status" panel appears; `/researcher` is reachable by URL before that.

## Progress log

### 2026-12-09 (Sonnet 5.5)
- The interrupted earlier run had left no changes, so this was done from scratch.
- Added `site/src/researcher/`: `rules.ts` (copy of the API's validation), `ApplicationForm.tsx`, `ObserverPreview.tsx`, `ResearcherPage.tsx` (all §8 states: none/withdrawn form, pending with read-only copy and Withdraw, approved with 👁 preview, rejected editable/after date/banned with reviewer message, 409 notice-changed message with input kept, server field errors, draft in component state only, leave warning), `ResearcherStatusLine.tsx` (profile line). Route `/researcher` in `App.tsx`; profile panel in `Profile.tsx`.
- Rule 8: the profile line is hidden while the notice version is a `-draft` (same pattern as the footer link, commit 50a540e); the route is reachable only by URL.
- Tests: `rules.test.ts` (28-case parity table + drift check against the API source), `ResearcherPage.test.tsx`, `ResearcherStatusLine.test.tsx`.
- Deviation: `site/src/usage/beacon.test.tsx` route check now exempts `/researcher` as well as `/admin` (the API allow-list does not know the page; changing it is outside this ticket). Not a loosened check on existing routes; see Follow-ups.
- Verify: `npm --prefix site test` passed; `tools/ci.sh` printed CI OK.
