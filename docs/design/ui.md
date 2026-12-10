# UI density and layout

Status: **approved** (2026-12-09). Tickets T-036–T-040.

## 1. Goal

App screens are compact and consistent, in the spirit of VMware's Clarity design system: small type, short controls, label-left forms, and spacing that comes from one scale. Every screen follows the same few rules, and a linter keeps new work on them. We keep our own dark palette and components. Clarity is the reference for density, not a dependency, and its look and branding are not copied.

## 2. What was wrong (review, 2026-12-09)

| Problem | Cause |
| --- | --- |
| "BlogAdmin" in the header, with no space between | `.topnav` has no `display: flex` or `gap` |
| Space-inefficient everywhere | 16px text with a 1.7 line height on app screens; generous padding on inputs (about 0.55rem) and panels (1.25rem); 1rem between fields |
| Research application: three lines per field | `.form label` is a flex column, so the 👁 marker drops onto its own line between label and input |
| Inconsistent gaps between admin groups | About a dozen spacing values (0.2–2.5rem), set per component, with no scale |
| "Review changes" buttons look attached to the wrong group | `.actions` adds `margin-top: 1.5rem` inside a form that already has a 1rem gap, so a button sits further from its own group than from the next |

## 3. Decisions

1. **Desktop only for now.** Pages use the desktop width (`--page-w`, 64rem); a narrow single-column container (the old `.page { max-width: 34rem }`) is a mobile pattern and isn't used. Added 2026-12-09 after the T-040 review found the application form squeezed to 544px. The target is 1280px and wider; layouts may assume at least 1024px. There's no work on narrow screens. Existing narrow-screen media queries may be deleted when their area is reworked.
2. **Label-left forms.** The label goes in a fixed column, with the control beside it.
3. **Reading pages (blog, legal) are a little more compact too:** 15px text with a 1.6 line height (was 16px with 1.7).
4. **Stylelint enforces the tokens** (§6).

## 4. Tokens

All defined in `site/src/styles/tokens.css`. They are the only place raw lengths may appear for spacing, type and control sizes.

| Token | Value | Use |
| --- | --- | --- |
| `--space-1` … `--space-6` | 4, 8, 12, 16, 24, 32px | every margin, padding and gap |
| `--font-xs` | 12px | hints, errors, meta, table captions |
| `--font-sm` | 13px | table cells, tabs, secondary text |
| `--font-md` | 14px | app body text, controls, buttons |
| `--font-lg` | 16px | group titles |
| `--font-xl` | 18px | section titles |
| `--font-2xl` | 22px | page titles |
| `--line-app` | 20px | app line height |
| `--font-read` / `--line-read` | 15px / 1.6 | blog and legal body text |
| `--control-h` | 28px | inputs, selects, buttons |
| `--control-h-sm` | 24px | row actions in tables |
| `--row-h` | 32px | table rows, nav items, tabs |
| `--label-w` | 15.5rem (11rem until the T-040 review: about 40% wider) | the label column of a form |
| `--control-w` | 28rem | default width of text inputs (textareas may span the row) |
| `--radius` | 3px | controls, panels, dialogs |
| `--page-w` | 64rem | the content width of every app page (`.page`, admin, `/researcher`, profile) |
| `--form-w` | label + gap + control (about 44rem) | pages that are a single form column (sign-in, registration) |
| `--read-w` | 72ch | blog posts, legal pages, landing |
| `--dialog-w` | 32rem | dialogs |
| `--topbar-h` / `--sidebar-w` | 48px / 14rem | app shell (were 56px / 18rem) |

Colours stay as they are (`--bg`, `--text`, `--accent` and the rest) and move into `tokens.css` unchanged.

## 5. Primitives and rules

Components live in `site/src/ui/`, each with a matching class in `site/src/styles/primitives.css`. Screens are built from these, not from one-off CSS.

- **`Field`** (`label`, `id`, `hint?`, `error?`, `marker?`, children): one grid row. The label sits in the `--label-w` column, right-aligned and vertically centred on the control. Its marker (for example 👁, with its screen-reader text) goes **inline after the label text**. The control goes in the second column; the hint, character count and error sit under the control in `--font-xs`, in that column. A field is one line plus at most one line of hint or error. `aria-describedby` links the hint and error, as today.
- **`CheckField`**: a checkbox with its label on the right, sitting in the control column, so a list of checkboxes lines up with the controls above it.
- **`FieldGroup`**: a `fieldset` for a set of checkboxes or radios. Its legend goes in the label column and the options in the control column.
- **`Group`** (`title?`, `actions?`, `tone?: 'default' | 'danger'`): a bordered section. **Its actions render in its own footer, inside the border**, aligned with the control column (primary first). Every form or edit set has exactly one `Group`, and its buttons belong to it.
- **`Stack`** (`gap: 1–6`) and **`Cluster`** (`gap: 1–6`, wraps): vertical and horizontal spacing. They are the only way to space siblings in a screen.
- **`Toolbar`**: one row of search, filters and primary actions above a table or list.
- **`PageHeader`**: page title, optional one-line description and page-level actions, in one block.
- **Buttons:** `.button` (primary), `.button-secondary` (outline), `.button-quiet` (text), `.button-danger`, and `.button-sm` for table rows. All are `--control-h` tall, or `--control-h-sm` for small ones.
- **Tables:** `--row-h` rows, `--font-sm`, `--space-1` × `--space-2` cell padding, and a sticky header in scrolling containers.
- **Tabs:** `--row-h` tall, `--font-sm`.
- **Dialogs:** a title, a body with a `Stack` gap of 3, and actions in a footer, aligned right. Cancel is the secondary button, the action is primary or danger.

### The proximity rule

Spacing **inside** a group is always smaller than spacing **between** groups.

| Between | Gap |
| --- | --- |
| a label and its control (columns) | `--space-3` |
| two fields | `--space-2` |
| a group's last field and its footer actions | `--space-3` |
| two groups, or a toolbar and its table | `--space-5` |
| a page header and the content | `--space-4` |
| two sections of a page | `--space-6` |

Buttons that act on a group are always in that group's footer, never placed after it.

## 6. Guardrails

- **Stylelint** (`stylelint` and `stylelint-config-standard`, both MIT) runs on `site/src/**/*.css` in `tools/check.sh` (the `site` area) and `tools/ci.sh`. Its built-in `declaration-property-value-allowed-list` allows only `0`, `auto`, `var(--space-*)` (also negated, or inside `calc()`) for `margin*`, `padding*`, `gap`, `row-gap`, `column-gap`, only `var(--font-*)` or `inherit` for `font-size`, and only the width tokens, `100%` or `none` for `max-width`. `tokens.css` is exempt. Any other exception needs a `stylelint-disable-next-line` comment that gives the reason.
- **No inline spacing:** a site test fails if a `.tsx` file passes margin, padding, gap or font size through `style={{…}}`.
- **UI gallery:** in development builds only, `/dev/ui` shows every primitive and state (field with marker, hint and error; groups with actions; toolbar with table; dialog; buttons). The production bundle doesn't include it. It's the reference for reviews and for ticket sessions.
- **CLAUDE.md** gains one line under Code style: site UI follows `docs/design/ui.md`, and stylelint enforces the tokens.

## 7. File layout

`styles.css` (1,130 lines) is split, so the remediation tickets can run in parallel without conflicts:

```
site/src/styles/
  tokens.css       tokens and colours (§4)
  base.css         reset, body, links, headings
  primitives.css   Field, Group, Stack, Cluster, Toolbar, PageHeader, buttons, tables, tabs, dialogs
  shell.css        topbar, top nav, left nav, footer, layout
  forms.css        sign-in, registration, profile, MFA, account deletion, the researcher application form
  admin.css        admin tabs (not Usage)
  usage.css        the Usage tab
  researcher.css   /researcher status views and the observer preview
  content.css      blog, legal pages, landing, not found
```

`main.tsx` imports them in this order.

## 8. Tickets

| # | Title | Depends | Files owned |
| --- | --- | --- | --- |
| T-036 | Tokens, primitives, gallery, stylelint, CSS split, header gap | — | `styles/tokens.css`, `base.css`, `primitives.css`, `site/src/ui/*`, tooling |
| T-037 | Forms onto the primitives (researcher application, auth, profile, MFA, deletion) | T-036 | `forms.css` and the form components |
| T-038 | Admin tabs onto the primitives (Permissions, Roles, Users, Routes, Features, Audit, Researchers) | T-036 | `admin.css` and `site/src/admin/*` except Usage |
| T-039 | Shell, `/researcher` views, Usage tab, reading pages | T-036 | `shell.css`, `usage.css`, `researcher.css`, `content.css` |
| T-040 | Review the UI against this document (human) | T-037, T-038, T-039 | — |

## Help and keyboard

Tips (`Tip`, glossary), the help panel and center, and the keyboard and focus rules are designed in `docs/design/help.md` (§3–§5); T-087 copies the keyboard rules into this document.

## Keyboard and focus

1. Tab order follows reading order (DOM order = visual order); **no positive `tabIndex`**; nothing focusable is invisible.
2. A **skip link** ("Skip to main content") is the first focusable element.
3. On route change, focus moves to the page's `h1` (`tabIndex={-1}`), and the title updates.
4. **Dialogs** trap focus, start on the first field (or the safest button for destructive ones), close with Escape, and return focus to their opener. The help panel isn't modal but returns focus the same way.
5. **Tabs** (Admin, Equipment): one tab stop for the tab list; arrow keys, Home and End move between tabs (roving `tabIndex`); the panel follows in order.
6. Tables with row actions: actions follow their row; a toolbar comes before the table.
7. Every interactive element shows a visible focus ring (`:focus-visible`, a token colour, ≥ 2px), never removed.
8. Forms: Enter submits only from single-line fields; errors on submit move focus to the first invalid field, and an error summary at the top links to each.

**Tests:** a helper `expectTabOrder(container, [names…])` (user-event `tab()`), and `expectNoAxeViolations(container)` run on every screen's main states. Each screen ticket asserts its order.

**Where it lives (T-087):** `SkipLink` and `RouteFocus` (`site/src/components/RouteFocus.tsx`; every page's `<main>` is `Main` from `site/src/ui`, id `main`), `Dialog` and `Tabs` in `site/src/ui` (`ConfirmDialog` and the Admin tabs use them), the ring tokens `--focus-color|width|offset` with one `:focus-visible` rule in `base.css`, and test helpers in `site/src/test/helpers.ts`. Stylelint rejects `outline: none` / `0`.
