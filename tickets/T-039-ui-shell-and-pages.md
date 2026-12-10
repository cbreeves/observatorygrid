---
id: T-039
title: Shell, researcher views, Usage tab and reading pages onto the UI primitives
milestone: M6 UI density
status: done
depends: [T-036]
size: M
model: sonnet
human_input: none
---
# T-039: Shell, researcher views, Usage tab and reading pages onto the UI primitives

## Goal
The app shell, the `/researcher` status views, the Usage tab and the reading pages use the tokens and primitives: a 48px top bar, a narrower left nav with `--row-h` items, and blog and legal pages at the slightly more compact reading size.

## Background
Design: `docs/design/ui.md` §3 (reading pages: 15px, 1.6), §4, §5 and the `/dev/ui` gallery from T-036. This ticket owns `shell.css`, `usage.css`, `researcher.css` and `content.css`, `site/src/components/` (except the form panels T-037 owns: `MfaPanel`, `DeleteAccountPanel`, `CommsNotice`, `SocialButtons`), `site/src/features/NavRenderers.tsx`, `site/src/researcher/` (except `ApplicationForm.tsx`), `site/src/admin/UsageTab.tsx` and `site/src/admin/usage/`, `site/src/legal/`, `site/src/pages/Landing.tsx`.

## Scope
1. **Shell:** top bar at `--topbar-h`, the brand, top nav and account area as `Cluster`s; left nav at `--sidebar-w` with `--row-h` items; footer compact; layout on the tokens.
2. **`/researcher` views** (`ResearcherPage.tsx` states, `ResearcherStatusLine`, `ObserverPreview`): `PageHeader`, status as `Group`s with their actions in the footer; the observer preview as a compact definition list.
3. **Usage tab:** the window, bucket and refresh controls in a `Toolbar`; counter tables compact; chart panels as `Group`s.
4. **Reading pages:** blog list and posts, Privacy, Terms, the Researcher Privacy Notice, Landing, Not found: `--font-read`/`--line-read`, headings on the scale, paragraph and list spacing on the tokens, a readable max width (about 72ch).
5. Delete legacy CSS in these areas that nothing uses any more; `lint:css` passes.
6. Tests: existing behaviour tests keep passing; add a test that the left nav and top nav render inside `Cluster`/`Stack` primitives, and that the Usage tab's controls are in a `Toolbar`.

## Out of scope
- Forms (T-037) and the admin tabs other than Usage (T-038).
- Rewriting any article or legal text (CLAUDE.md rule 7): spacing and type only.
- Colours, wording and behaviour: this is layout and density only. A test that checks behaviour must keep passing unchanged; tests that pin markup may be updated to the new structure, with a line in the log saying which and why.
- Narrow-screen layouts (desktop only, `docs/design/ui.md` §3).

## Acceptance criteria
- [x] Shell, `/researcher` views, Usage tab and reading pages use the tokens and primitives as in Scope 1–4.
- [x] Reading pages use 15px/1.6; app screens 14px.
- [x] `lint:css` passes; tests in Scope 6 pass.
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
- 2026-12-09: Shell: header, account area and footer are `Cluster`s, left-nav list is a `Stack`, nav items are `--row-h` tall, topbar/sidebar on the 48px/14rem tokens, compact footer; narrow-screen media queries deleted. `/researcher` views use `PageHeader`/`Stack`/`Group` (withdraw and retry actions in the group footer); `readonly-copy` and the observer preview are compact label/value grids; `ResearcherStatusLine` is a `Group`. Usage tab: `Stack` of `Group`s, window/bucket/refresh controls in `Toolbar`s, tables use the `.table` primitive (the section headings are now the Groups' h2 rather than h3). Reading pages (`.post`, `.legal`, `.landing`, not found): 15px/1.6, max width 72ch, paragraph/list/heading spacing on tokens, headings on the scale, compact tables. Removed unused `.usage-bar/-section/-controls`, `.topnav`/`.account` flex rules.
  - Tests: added `site/src/components/shell.test.tsx` (nav in Cluster/Stack) and a Usage Toolbar/Group test in `usage.test.tsx`. No existing test was changed.
  - Verify: `npm --prefix site run lint:css` pass; `npm --prefix site test` 159 passed; `tools/ci.sh` CI OK.
  - Deviation: `.page` max-width left at 34rem (forms, T-037's area); only reading pages widened.
