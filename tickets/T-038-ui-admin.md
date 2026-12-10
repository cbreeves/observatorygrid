---
id: T-038
title: Admin tabs onto the UI primitives
milestone: M6 UI density
status: done
depends: [T-036]
size: L
model: sonnet
human_input: none
---
# T-038: Admin tabs onto the UI primitives

## Goal
The admin tabs are compact and consistent: each editable set is a `Group` with its own actions in its footer, lists sit under a `Toolbar`, tables and tabs use the compact sizes, and spacing between groups is the same everywhere.

## Background
Design: `docs/design/ui.md` §5 (`Group`, `Toolbar`, `PageHeader`, tables, tabs, dialogs, the proximity rule) and the `/dev/ui` gallery from T-036. This ticket owns `site/src/styles/admin.css` and `site/src/admin/*`, **except** the Usage tab (`UsageTab.tsx`, `site/src/admin/usage/`), which is T-039's. The review found uneven gaps between groups, and the Users tab's "Review role changes…" and "Review grant changes…" buttons looked attached to the group below them.

## Scope
1. **`AdminPage`:** `PageHeader` plus compact tabs.
2. **Permissions, Roles, Routes, Features, Audit:** create and search forms as `Toolbar`s above their tables or lists; each card or editable row a `Group` (or a compact table row with `.button-sm` actions); every edit's buttons in its own group's footer.
3. **Users:** search `Toolbar`; the user detail as a `PageHeader`-style block with the `admin-dl` facts; **Roles** and **Direct grants** each a `Group` (`FieldGroup` of `CheckField`s) with its "Review … changes…" button in that group's footer; the revoke/sign-out actions in their own `Group`.
4. **Researchers:** the queue as a compact table under a `Toolbar`; the detail as `Group`s by section, the decision form as a `Group` with its actions in the footer.
5. **Dialogs** (`useConfirm` and the others in `shared.tsx`): the §5 dialog layout.
6. Delete legacy admin CSS that nothing uses any more; everything left in `admin.css` is on the tokens.
7. Tests: existing behaviour tests keep passing. Add tests that the Users tab's role and grant buttons are inside their own groups (the bug from the review), and that each tab renders its create/search controls inside a `Toolbar`.

## Out of scope
- The Usage tab (T-039), forms outside admin (T-037).
- The admin behaviour follow-ups in T-009 and T-024 (social-only admins, provider groups, flag delay).
- Colours, wording and behaviour: this is layout and density only. A test that checks behaviour must keep passing unchanged; tests that pin markup may be updated to the new structure, with a line in the log saying which and why.
- Narrow-screen layouts (desktop only, `docs/design/ui.md` §3).

## Acceptance criteria
- [x] Every admin tab in Scope 1–5 uses the primitives; every action button is inside the group it acts on.
- [x] The Users tab's role and grant buttons are in their own group footers (test).
- [x] Gaps follow the proximity rule (only `--space-2/3` inside groups, `--space-5` between them); `lint:css` passes.
- [x] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix site run lint:css
npm --prefix site test
tools/ci.sh
```

## Follow-ups
-

## Progress log
- 2026-12-09: Moved the Permissions, Roles, Users, Routes, Features, Audit and Researchers tabs onto the primitives.
  - `AdminPage` uses `PageHeader` and `.tabs`. Create and search forms are `Toolbar`s above their tables or lists.
  - Role, route and feature cards are `Group`s, and each edit's buttons are in that group's footer. Roles and Direct grants in the Users tab are separate `Group`s (`FieldGroup` of `CheckField`s) with their own "Review … changes…" buttons. Revoke and sign-out are in their own group, titled "Access and sessions" (a new title, so the group has a heading).
  - The Researchers queue is a `.table` under a `Toolbar`. The detail and the decision and terms forms are `Group`s with their actions in the footer.
  - `ConfirmDialog` uses the `.dialog` layout, with Cancel as the secondary button. `GuardedButton` defaults to `.button-sm`. `CheckList` is a `FieldGroup`.
  - `admin.css` lost the legacy tabs, cards, row-actions, create/search, checks, dialog and review-form rules. I kept `.admin-table` because UsageTab (T-039) still uses it.
  - Tests: one markup test changed. The Routes ordering test now reads level-2 headings, because `Group` titles are `h2` (it filters out the tab's own "Routes" heading). New tests: the Users role, grant and sessions buttons are in their own group footers; Permissions, Roles, Users and Audit controls are in a `Toolbar`; the Researchers filter is in a `Toolbar` above a `.table`. Routes and Features have no create or search controls, so they have no Toolbar test.
  - Verify: `npm --prefix site run lint:css` passes, `npm --prefix site test` passes, `tools/ci.sh` passes.
