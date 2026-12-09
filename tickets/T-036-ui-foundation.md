---
id: T-036
title: UI foundation: tokens, primitives, gallery, stylelint, CSS split
milestone: M6 UI density
status: done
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
- [x] `styles.css` is split as in §7; `tokens.css` holds the §4 tokens.
- [x] The `site/src/ui` primitives exist, with the unit tests in Scope 5.
- [x] `/dev/ui` exists in dev only; a test shows the production build doesn't include it.
- [x] Top-nav links are spaced, with a test.
- [x] `npm --prefix site run lint:css` passes and runs in `tools/check.sh` and `tools/ci.sh`; the stylelint licenses are recorded.
- [x] The no-inline-spacing test passes.
- [x] CLAUDE.md has the UI line.
- [x] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix site run lint:css
npm --prefix site test
tools/ci.sh
```

## Follow-ups
- T-037: `.application-form .field` (forms.css) overrides the primitive `.field` grid inside the application form; drop it when the form moves onto `Field`.
- T-038: `.admin-tabs`, `.admin-dialog`/`.admin-backdrop` and `.admin-table` duplicate the primitives' `.tabs`, `.dialog*` and `.table`; switch the admin tabs to the primitive classes and delete the copies. `.admin-table caption/.num/tfoot` live in admin.css but the Usage tab uses them too.
- T-039: the narrow-screen media queries in shell.css and forms.css are still there (desktop only, ui.md §3 allows deleting them).
- The existing test "the admin code is a separate chunk" (`admin/admin.test.tsx`) runs `vite build` under vitest's `NODE_ENV=test`, so it checks a development build. Setting `NODE_ENV=production` as `dev/gallery.test.tsx` does would make it check what ships.
- Nobody has looked at `/dev/ui` in a browser yet (no browser in the headless session); T-040 should start there.

## Progress log

### 2026-12-09 (headless session)
**Done.**
- Split `site/src/styles.css` (deleted) into `site/src/styles/{tokens,base,primitives,shell,forms,admin,usage,researcher,content}.css`; `main.tsx` imports them in the §7 order. A script checked that every selector of the old file exists in the new ones. Placement calls: `.notice`, `.hint`, `.error`, `.info`, buttons, `.panel*`, `.form`, `.checkbox`, `.actions` → primitives.css (shared everywhere); `.page` → shell.css; `.legal-notice`, `.qr`, `.secret` → forms.css; `.pending-count`, `.avatar*` → shell.css; `.preserve`, `.sr-only`, `.visually-hidden`, `.muted` → base.css; `.admin-table caption/.num/tfoot` → admin.css.
- `tokens.css`: §4 tokens + the colours unchanged; `--topbar-height`/`--sidebar-width` → `--topbar-h: 48px`/`--sidebar-w: 14rem`, all uses updated.
- `base.css`: body `--font-md`/`--line-app`; h1–h4 at `--font-2xl/xl/lg/md`; `.post`, `.legal`, `.landing` use `--font-read`/`--line-read`.
- Primitives in `site/src/ui/` (`Field`, `CheckField`, `FieldGroup` in Field.tsx; `Group`; `Stack`, `Cluster`, `Toolbar`, `PageHeader` in layout.tsx; `index.ts`) with their CSS, plus buttons (`.button`, `-secondary`, `-quiet`, `-danger`, `-sm`), `.table`/`.table-scroll` (sticky header), `.tabs`, `.dialog*` and a standalone `.control` class. Legacy classes kept and moved onto the tokens. `Field` clones its one control element to set `id`, `aria-describedby` (keeping any existing value) and `aria-invalid`.
- Tests: `site/src/ui/ui.test.tsx` (marker inside the label after the text; hint/error linked and after the control; Group actions in its own footer, not a sibling; FieldGroup is fieldset/legend; CheckField, Stack/Cluster, Toolbar, PageHeader).
- Gallery `site/src/dev/UiGallery.tsx` at `/dev/ui`, registered in `App.tsx` only under `import.meta.env.DEV` (unlinked). `site/src/dev/gallery.test.tsx` renders it and runs a production build, checking that no chunk has a module from `src/dev/`, the marker string `og-ui-gallery`, or `/dev/ui`. Vitest sets `NODE_ENV=test`, which makes `vite build` a development build (DEV true, `jsxDEV`), so the test builds with `NODE_ENV=production` and asserts there's no `jsxDEV`. Checked that it fails when the DEV guard is replaced with `true` (then reverted).
- Header: `TopNav` renders a `<Cluster as="nav" gap={4} className="topnav">`, and `.topnav` itself has `display: flex; gap: var(--space-4)`. Test in `features/access.test.tsx` (Blog and Admin links in a nav with `cluster gap-4`).
- Stylelint: `stylelint` 18.2.0 (license **MIT**) and `stylelint-config-standard` 41.1.0 (license **MIT**), read from their `package.json`. Their 25 new transitive packages: MIT 18, MIT-0 3, ISC 2, CC0-1.0 1, PSF-2.0 1 (`argparse`, the Python-2.0 license, which is on the allowed list). `site/.stylelintrc.json` has the §6 `declaration-property-value-allowed-list` (margin*/padding*: 0, auto (margin only), `var(--space-1..6)` or `calc()` of vars and numbers; gap/row-gap/column-gap: 0 or `var(--space-N)`; font-size: `var(--font-*)` or `inherit`), `tokens.css` is ignored, and disables must give a reason (`reportDescriptionlessDisables`). A probe file confirmed it flags `1rem`, `10px`, `0.9rem`, `calc(10px + …)` and `--space-7`, and allows the token forms. `npm --prefix site run lint:css`; `site lint` step in `tools/ci.sh` and in `tools/check.sh`'s site area. `tests/python` doesn't list the steps, so it needed no change. CONTRIBUTING.md's ci.sh line names the lint step (tickets/README.md doesn't list the steps).
- Existing CSS moved to the nearest tokens (the density change). One `stylelint-disable-next-line`, with its reason: `.post code { font-size: 0.9em }` (relative, so inline code scales with its heading).
- No-inline-spacing test: `site/src/ui/inline-spacing.test.ts`. The `ResearchersTab.tsx` inline styles became classes (`preserve`, `review-days`).
- CLAUDE.md: the UI line under Code style.

**Deviations / notes**
- `no-descending-specificity` (from stylelint-config-standard) is turned off in `.stylelintrc.json`. It flagged ordering between unrelated selectors (`.sidebar li a` vs `.topnav a:hover`, `.button:disabled` vs `.button:hover:not(:disabled)`), the rule is a known source of false positives, and it has nothing to do with the token guardrail. JSON allows no comment, so the reason is recorded here.
- stylelint-config-standard also asked for: `clip` (deprecated) → `clip-path: inset(50%)` in `.visually-hidden` (same effect as `.sr-only`); media queries in range notation (`width <= 48rem`); `#fff`/`#000`, and `rgb(0 0 0 / 60%)`. The colours are the same values.
- `.button-quiet` is now a text button (transparent border), as §5 describes.
- Test changed that isn't new: `usage/beacon.test.tsx` adds `/dev/ui` to `NOT_COUNTED`, next to `/admin` and `/researcher`, because that test reads every `<Route path>` in App.tsx and the dev-only gallery is never a counted page. No behaviour test was changed.

**Verification**
- `npm --prefix site run lint:css`: passes.
- `npm --prefix site test`: 15 files, 155 tests passed.
- `tools/ci.sh`: CI OK (including the new `site lint` step; python tests: 72).

