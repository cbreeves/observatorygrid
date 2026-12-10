---
id: T-087
title: Keyboard foundation: rules, skip link, route focus, dialog focus, roving tabs, focus ring, test helpers
milestone: M12 Help and keyboard
status: done
depends: [T-086]
size: M
model: sonnet
human_input: none
---
# T-087: Keyboard foundation: rules, skip link, route focus, dialog focus, roving tabs, focus ring, test helpers

## Goal
The app-wide keyboard behaviour of `docs/design/help.md` §5 is in place and documented, with helpers that let every screen test its tab order and accessibility.

## Background
Design: `docs/design/help.md` §5, decision 3. Add `@testing-library/user-event` (MIT) and `axe-core` (MPL-2.0, used unmodified) as dev dependencies; record both licenses in the progress log (T-053's checker must pass).

## Scope
1. Copy §5's rules into `docs/design/ui.md` (a "Keyboard and focus" section).
2. Skip link in the shell; focus to `h1` on route change.
3. Dialog primitive (or the existing dialogs' shared code): focus trap, initial focus, Escape, focus return to opener.
4. Roving-`tabIndex` tabs primitive (arrow keys, Home, End), used by Admin tabs.
5. Focus-visible ring token and styles across buttons, links, inputs, tabs, Tip; stylelint keeps `outline: none` out unless replaced.
6. Test helpers `expectTabOrder` and `expectNoAxeViolations` in `site/src/test/`; used in the gallery test for every primitive.

## Out of scope
- Fixing individual screens (T-088, T-089).

## Acceptance criteria
- [x] Scope 1–6.
- [x] `npm --prefix site run lint:css` passes.
- [x] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix site test
npm --prefix site run lint:css
tools/ci.sh
```

## Follow-ups
- Colour contrast and real focus-ring visibility aren't checkable in jsdom (axe's `color-contrast` rule is off in `expectNoAxeViolations`); covered by the human keyboard walkthrough / later Playwright tests.
- Equipment tabs (help.md §5 rule 5) don't exist yet; they should use `Tabs` when built.

## Progress log

### 2026-12-09
- Earlier interrupted run left nothing in the worktree; implemented from scratch.
- Added dev dependencies `@testing-library/user-event` 14.6.14 (MIT) and `axe-core` 4.14.1 (MPL-2.0, unmodified); the `licenses` CI step accepts both.
- Scope 1: "Keyboard and focus" section in `docs/design/ui.md`. 2: `SkipLink`, `RouteFocus` and `Main` (id `main`, all pages) in App; h1 focus on path change (waits for lazy pages). 3: `Dialog` primitive (trap, initial focus, Escape, focus return); `ConfirmDialog` and gallery dialog use it. 4: `Tabs` primitive (roving tabIndex, arrows, Home, End); Admin and gallery use it. 5: `--focus-*` tokens, one `:focus-visible` rule in `base.css` (per-component rules removed), stylelint rule rejecting `outline: none|0`. 6: `expectTabOrder` and `expectNoAxeViolations` in `site/src/test/helpers.ts`; gallery test asserts axe-clean and the full tab order; new `ui/keyboard.test.tsx`.
- Verification: `npm --prefix site test` (175 passed), `npm --prefix site run lint:css`, `tools/ci.sh` all pass.
- Deviations: none.
