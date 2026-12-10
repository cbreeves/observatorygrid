---
id: T-037
title: Forms onto the UI primitives
milestone: M6 UI density
status: done
depends: [T-036]
size: M
model: sonnet
human_input: none
---
# T-037: Forms onto the UI primitives

## Goal
Every form is label-left and compact: one row per field, the 👁 marker inline after its label, hints and errors under the control, and each form's buttons in its own group footer.

## Background
Design: `docs/design/ui.md` §5 (`Field`, `CheckField`, `FieldGroup`, `Group`, the proximity rule) and the `/dev/ui` gallery from T-036. This ticket owns `site/src/styles/forms.css`. The review found the researcher application at three lines per field because the 👁 marker sat on its own line.

## Scope
Move these onto `Field`/`CheckField`/`FieldGroup`/`Group`/`Stack`, and their CSS into `forms.css` on the tokens:
1. **Researcher application form** (`site/src/researcher/ApplicationForm.tsx`): replace its local `Field` with `site/src/ui` `Field`, passing the 👁 marker (`Eye`) as `marker`; group the sections (`Institution`, `You`, `Your research`, notice acceptance) as `Group`s, with Submit/Resubmit in the last group's footer. Textareas span the control column.
2. **Sign in, register, confirm code, forgot and reset password** (`site/src/pages/SignIn.tsx`, `Register.tsx`, and their sub-forms), social buttons in a `Cluster`.
3. **Profile** (`site/src/pages/Profile.tsx`): profile fields, email opt-in (`CommsNotice`), `MfaPanel`, `DeleteAccountPanel` (a `Group` with `tone='danger'`); each panel's buttons in its own footer.
4. Delete the legacy `.form`, `.form .row`, `.form label`, `.actions` rules (and any others) that no screen uses after this, and only those: check with a search.
5. Tests: the existing behaviour tests keep passing; add one per form that the submit button is inside the form's group footer, and for the application form that each 👁 marker is inside its `<label>`.

## Out of scope
- Admin screens (T-038), the `/researcher` status views and the shell (T-039).
- Colours, wording and behaviour: this is layout and density only. A test that checks behaviour must keep passing unchanged; tests that pin markup may be updated to the new structure, with a line in the log saying which and why.
- Narrow-screen layouts (desktop only, `docs/design/ui.md` §3).

## Acceptance criteria
- [x] Each form in Scope 1–3 uses the primitives; no field takes more than one line plus one line of hint or error.
- [x] The 👁 marker is inline after its label (test).
- [x] Every form's buttons are in its own group footer (tests).
- [x] Unused legacy form CSS is removed; `lint:css` passes.
- [x] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix site run lint:css
npm --prefix site test
tools/ci.sh
```

## Follow-ups
- After T-038/T-039: delete legacy `.form`, `.form label`, `.actions`, `.panel`, `.hint`, `.error`, `.info` from `primitives.css`.

## Progress log

### 2026-12-09
- Moved the researcher application, sign in / forgot / reset / MFA code, register / confirm code, profile (name, email opt-in), `MfaPanel` and `DeleteAccountPanel` (danger group) onto `Field`/`CheckField`/`FieldGroup`/`Group`/`Stack`; social buttons are in a `Cluster`. Each form's buttons are in its own `Group` footer; 👁 is the `marker` of `Field`/`FieldGroup`.
- `forms.css`: removed `.form .row`, the narrow-screen override and all `.application-form` rules. Kept `.social`, `.choice-grid`, `.count` and the profile rules, re-spaced on tokens.
- Deviation: the legacy `.form`, `.form label`, `.actions`, `.panel`, `.hint`, `.error`, `.info` rules in `primitives.css` are still used by the admin screens (T-038) and `ResearcherStatusLine` (T-039), so they stay; a search showed no other legacy rule is now unused. T-038/T-039 should delete them.
- Tests: added a footer test per form (`pages/forms.test.tsx`) and a footer + 👁-in-label test for the application form. Existing behaviour tests unchanged and passing. The `Eye` marker lost its leading space (the marker has its own margin); no test depended on it.
- Verify: `npm --prefix site run lint:css`, `npm --prefix site test` (164 pass), `tools/ci.sh` all OK.
