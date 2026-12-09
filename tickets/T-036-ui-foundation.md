---
id: T-036
title: UI foundation: tokens, primitives, gallery, stylelint, CSS split
milestone: M6 UI density
status: todo
depends: []
size: M
model: opus
human_input: none
---
# T-036: UI foundation: tokens, primitives, gallery, stylelint, CSS split

## Goal
The site has one spacing and type scale, the layout primitives every screen will use, a dev-only gallery that shows them, and a linter that keeps new CSS on the tokens. The header's top-nav links are spaced.

## Background
Design: `docs/design/ui.md` (all of it, especially §4 tokens, §5 primitives and the proximity rule, §6 guardrails, §7 file layout). It records the review of 2026-12-09 and the decisions: desktop only, label-left forms, slightly more compact reading pages, stylelint. T-037, T-038 and T-039 run in parallel after this ticket and each owns its own CSS files, so the split in §7 has to be finished here.

## Scope
1. **Split `site/src/styles.css`** into the files in §7, moving each rule to the file for its area without changing it (except as below). `main.tsx` imports them in the §7 order. Delete `styles.css`.
2. **`tokens.css`:** the §4 tokens, plus the existing colour variables unchanged. Change `--topbar-height`/`--sidebar-width` to `--topbar-h: 48px`/`--sidebar-w: 14rem` and update their uses.
3. **`base.css`:** app body text `--font-md`/`--line-app`; headings at the §4 sizes; reading pages (`.post`, legal pages, landing) use `--font-read`/`--line-read`.
4. **Primitives** in `site/src/ui/` (`Field`, `CheckField`, `FieldGroup`, `Group`, `Stack`, `Cluster`, `Toolbar`, `PageHeader`, plus an `index.ts`) and their CSS in `primitives.css`, exactly as §5 describes: buttons (`.button`, `-secondary`, `-quiet`, `-danger`, `-sm`), tables, tabs and dialogs too. Keep the existing class names working (`.button`, `.button-quiet`, `.button-danger`, `.panel`, `.form`, `.actions`, `.hint`, `.checkbox`) so screens not yet migrated still render; restyle them onto the tokens.
5. **Unit tests** for the primitives (`site/src/ui/ui.test.tsx`): `Field` renders the marker inside the `<label>` after the text; hint and error are linked by `aria-describedby` and rendered after the control; `Group` renders its actions inside the group element (its footer), never as a sibling; `FieldGroup` uses `fieldset`/`legend`.
6. **Gallery:** `/dev/ui`, registered only when `import.meta.env.DEV`, showing every primitive and state from §6. Add a test that the production build contains no gallery code (extend the existing "admin code is a separate chunk" build test, or a new one that checks the built output for a marker string from the gallery).
7. **Header:** `.topnav` becomes a `Cluster` (or `display: flex` with `gap: var(--space-4)`), so top-nav links are spaced. Test: two top-nav items render in a flex container with a gap (check the class).
8. **Stylelint:** add `stylelint` and `stylelint-config-standard` as site dev dependencies (check both licenses are MIT in their `package.json` and record that in the log), `site/.stylelintrc.json` with the §6 rule (`declaration-property-value-allowed-list`) and `tokens.css` exempt, and an `npm --prefix site run lint:css` script. Add a `site lint` step to `tools/ci.sh` and to `tools/check.sh`'s `site` area; update `tests/python` if they list the steps. Existing CSS must pass: convert raw values to the nearest token (this is the density change), and use a commented `stylelint-disable-next-line` only for real exceptions (for example `1px` borders aren't spacing and aren't covered).
9. **No inline spacing test:** a site test that fails if any `.tsx` under `site/src` passes `margin`, `padding`, `gap` or `fontSize` in `style={{…}}`. Fix the existing cases in `admin/ResearchersTab.tsx` (lines ~79–82, ~244) by giving them classes.
10. **CLAUDE.md:** under Code style add: "Site UI follows `docs/design/ui.md`: build screens from `site/src/ui` primitives and the tokens; stylelint enforces them (`npm --prefix site run lint:css`)."
11. **README for the gates:** if `CONTRIBUTING.md` or `tickets/README.md` lists what `ci.sh` runs, add the lint step.

## Out of scope
- Moving screens onto the primitives (T-037, T-038, T-039). Here they only need to keep working with the restyled legacy classes.
- Colours, wording and behaviour: this is layout and density only. A test that checks behaviour must keep passing unchanged; tests that pin markup may be updated to the new structure, with a line in the log saying which and why.
- Narrow-screen layouts (desktop only, `docs/design/ui.md` §3).

## Acceptance criteria
- [ ] `styles.css` is split as in §7; `tokens.css` holds the §4 tokens.
- [ ] The `site/src/ui` primitives exist, with the unit tests in Scope 5.
- [ ] `/dev/ui` exists in dev only; a test shows the production build doesn't include it.
- [ ] Top-nav links are spaced, with a test.
- [ ] `npm --prefix site run lint:css` passes and runs in `tools/check.sh` and `tools/ci.sh`; the stylelint licenses are recorded.
- [ ] The no-inline-spacing test passes.
- [ ] CLAUDE.md has the UI line.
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
