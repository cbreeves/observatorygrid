# Help, tooltips and keyboard use

Status: **approved plan** (2026-12-09). Tickets T-086–T-097. Extends `docs/design/ui.md` (primitives, tokens) and the navigation access rule (`docs/design/feature-flags.md`).

## 1. Goal

Every screen explains itself: short **tips** on terms and fields, a **Help** link to a fuller article that opens beside the page, and a searchable **help center**. Everything works from the keyboard in a sensible order.

## 2. Decisions (2026-12-09)

1. **Side panel and `/help` center.** A page's Help link opens its article in a right-hand panel (the page and any half-filled form stay intact); `/help` lists and searches every article the user may see.
2. **Help for features not built yet comes in its own ticket per feature** (T-093–T-097), after that feature's UI ticket. Feature tickets themselves don't change.
3. **Testing:** keyboard order with `@testing-library/user-event` (MIT) and accessibility rules with `axe-core` (MPL-2.0, unmodified) in vitest, now; real-browser tests (Playwright) later. A human keyboard-only walkthrough covers what jsdom can't (focus rings, layout).
4. Help articles are drafted in tickets and **reviewed by the human** before the `help` flag goes on (T-092). They are original documentation: CC BY 4.0 (`LICENSING.md`), not `site/src/posts/` articles.

## 3. Tips

- **`Tip`** primitive in `site/src/ui`: an ⓘ button placed after a label or term. It opens on **hover and on keyboard focus or tap**, closes with **Escape** and on blur, stays open while hovered (WCAG 1.4.13), and is linked with `aria-describedby`. At most ~200 characters, plain text, plus an optional "More in Help" link that opens the panel at an anchor.
- Text comes from **`site/src/help/glossary.ts`** (key → term, short definition, optional article anchor), so a term reads the same everywhere (FWHM, HFR, image scale, f-ratio, Bortle, SQM, hard vs. preferred requirement, commitment, Observation License…). `Field` gains `tip?: GlossaryKey`.
- Inline hints stay for anything the user **must** know to fill a field; tips are for definitions and background only.
- `title=` attributes are not used for information (invisible to keyboard and touch users); a test fails on new ones outside an allow-list (e.g. `Group`'s `title` prop, which is a heading).

## 4. Help articles, panel and center

- **Articles** in `site/src/help/articles/` as HTML fragments (like posts, no Markdown dependency), registered in `site/src/help/index.ts` with: `id`, `title`, `area`, `summary`, `keywords`, `routes` (the pages it helps with, for the Help link), and `access` (the same rule as navigation items: feature flag and permission). An article the user can't access is never listed, linked or rendered, so help for unreleased features stays hidden (CLAUDE.md rule 8) and admin articles show only to admins.
- **Areas:** Getting started (accounts, sign-in, MFA), Your data and privacy, Becoming a researcher, Equipment, Finding and committing to requests, Creating requests, Responding and uploading, Reading the analysis, Administration.
- **PageHeader** gains a **Help** link when an article lists the current route.
- **Panel:** a non-modal complementary region on the right (`--dialog-w`), with its own heading, focus moved into it on open and back to the Help link on close (Escape or ✕), links between articles inside the panel, "Open in help center".
- **Center** `/help`: areas with their articles, and a search box (client-side, over title, summary, keywords and text; no dependency). `/help/:id` renders one article.
- **Flag** `help` (`removeWith: 'T-092'`) hides the Help links, tips' "More in Help" links and `/help` until the content is reviewed; tips themselves ship ungated (they're part of the forms).

## 5. Keyboard and focus rules (added to `ui.md`)

1. Tab order follows reading order (DOM order = visual order); **no positive `tabIndex`**; nothing focusable is invisible.
2. A **skip link** ("Skip to main content") is the first focusable element.
3. On route change, focus moves to the page's `h1` (`tabIndex={-1}`), and the title updates.
4. **Dialogs** trap focus, start on the first field (or the safest button for destructive ones), close with Escape, and return focus to their opener. The help panel isn't modal but returns focus the same way.
5. **Tabs** (Admin, Equipment): one tab stop for the tab list; arrow keys, Home and End move between tabs (roving `tabIndex`); the panel follows in order.
6. Tables with row actions: actions follow their row; a toolbar comes before the table.
7. Every interactive element shows a visible focus ring (`:focus-visible`, a token colour, ≥ 2px), never removed.
8. Forms: Enter submits only from single-line fields; errors on submit move focus to the first invalid field, and an error summary at the top links to each.

**Tests:** a helper `expectTabOrder(container, [names…])` (user-event `tab()`), and `expectNoAxeViolations(container)` run on every screen's main states. Each screen ticket asserts its order.

## 6. Tickets

| # | Title | Depends | Model |
| --- | --- | --- | --- |
| T-086 | Help foundation: `Tip`, glossary, article registry with access, panel, `/help` center and search, `help` flag | — | sonnet |
| T-087 | Keyboard foundation: rules in ui.md, skip link, route focus, dialog focus return, roving tabs, focus ring, test helpers (user-event, axe) | T-086 | sonnet |
| T-088 | Keyboard and axe fixes with tests: public pages, sign-in, register, profile, MFA, account deletion, researcher application | T-087 | sonnet |
| T-089 | Keyboard and axe fixes with tests: Admin console (all tabs and dialogs) | T-087 | sonnet |
| T-090 | Help content and tips: getting started, your data and privacy, becoming a researcher | T-088 | sonnet |
| T-091 | Help content and tips: administration | T-089 | sonnet |
| T-092 | Review help and keyboard walkthrough; turn on `help` (human) | T-090, T-091 | — |
| T-093 | Help: equipment, imaging trains, sites, profile | T-058, T-087 | sonnet |
| T-094 | Help: finding and committing to requests | T-066, T-087 | sonnet |
| T-095 | Help: creating requests, templates and requirements; admin Requests tab | T-065, T-067, T-087 | sonnet |
| T-096 | Help: responding, the Observation License, uploading | T-075, T-076, T-087 | sonnet |
| T-097 | Help: reading the analysis (incl. quality flags, calibration, request-fit) | T-084, T-101, T-087 | sonnet |
