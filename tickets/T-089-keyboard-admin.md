---
id: T-089
title: Keyboard and axe fixes with tests: Admin console
milestone: M12 Help and keyboard
status: todo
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
- [ ] Scope 1–4.
- [ ] `npm --prefix site run lint:css` passes.
- [ ] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix site test
npm --prefix site run lint:css
tools/ci.sh
```

## Follow-ups
-

## Progress log
