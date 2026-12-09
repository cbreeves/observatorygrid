---
id: T-087
title: Keyboard foundation: rules, skip link, route focus, dialog focus, roving tabs, focus ring, test helpers
milestone: M12 Help and keyboard
status: todo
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
- [ ] Scope 1–6.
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
