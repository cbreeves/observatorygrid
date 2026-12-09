---
id: T-089
title: Keyboard and axe fixes with tests: Admin console
milestone: M12 Help and keyboard
status: done
depends: [T-087]
size: M
model: sonnet
human_input: none
---
# T-089: Keyboard and axe fixes with tests: Admin console

## Goal
Every Admin tab and dialog has a sensible tab order, roving tabs, and no axe violations, proven by tests.

## Background
Rules: `docs/design/help.md` §5. Screens: `site/src/admin/` (Users, Roles, Permissions, Routes, Audit, Usage, Researchers, Features) and their dialogs.

## Scope
1. Admin tabs use the roving tabs primitive; toolbars before tables; row actions after their row; dialogs follow §5.4 (destructive ones start on Cancel).
2. Usage charts: keyboard-reachable controls and a text alternative (summary table) for each chart.
3. Tests per tab and dialog: `expectTabOrder`, `expectNoAxeViolations`.
4. Browser-only concerns listed for T-092.

## Out of scope
- Public screens (T-088); admin help content (T-091).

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
- T-092 (browser-only): Enter/Space toggling of the usage charts' `<details>` data tables, the focus ring on `<summary>`, uPlot's hover readout has no keyboard equivalent beyond the data table, and colour contrast (jsdom skips it).

## Progress log

- 2026-12-09: Reviewed the worktree (nothing from the earlier run was left). The Admin tabs and every dialog already used the T-087 primitives (`Tabs`, `Dialog`, `Toolbar`; `ConfirmDialog` starts on Cancel), so scope 1 needed tests, not changes.
  - Usage charts: new `usage/SeriesTable.tsx` renders each chart's numbers as a table in a `<details>` (a keyboard-reachable summary) after the chart; wired to the counters chart and both Lambda charts; small CSS in `usage.css`.
  - axe findings fixed: `heading-order` in Usage (`h4` under `h2` → `h3`) and in the researcher review detail (`h4` "Answers" → `h3`); styles are identical for h3/h4.
  - New `site/src/admin/keyboard.test.tsx` (16 tests): roving tabs and Tab into the panel; `expectTabOrder` and `expectNoAxeViolations` for Permissions, Roles (list, editor), Users (search, open user), Routes (list, editor), Features, Audit, Usage, Researchers (queue, review detail); dialogs (permission create, role review, role delete, user revoke, feature change, researcher decision) start on Cancel, trap Tab, close on Escape and return focus; each chart has a data table.
  - Verify: `npm --prefix site test` 219 passed; `npm --prefix site run lint:css` clean; `tools/ci.sh` CI OK.
  - Deviations: none. Browser-only items listed under Follow-ups for T-092.
