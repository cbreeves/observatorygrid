---
id: T-086
title: Help foundation: Tip, glossary, article registry, panel, /help center, help flag
milestone: M12 Help and keyboard
status: done
depends: []
size: M
model: sonnet
human_input: none
---
# T-086: Help foundation: Tip, glossary, article registry, panel, /help center, help flag

## Goal
The building blocks for in-app help exist: an accessible Tip, a glossary, an access-aware article registry, the side panel, the searchable help center and the `help` flag.

## Background
Design: `docs/design/help.md` §3, §4, §2. UI rules: `docs/design/ui.md`, primitives in `site/src/ui`, gallery at `/dev/ui`. Access rule and flags: `site/src/features/` (reuse the navigation access rule; don't duplicate it).

## Scope
1. `Tip` primitive (§3: hover, focus, tap, Escape, hover-persistent, `aria-describedby`); `Field` gains `tip?: GlossaryKey`; gallery entries.
2. `site/src/help/glossary.ts` with typed keys; start with the terms existing screens use (MFA, authenticator app, recovery, researcher application, roles, permissions, feature flag, audit, usage counters).
3. `site/src/help/index.ts` registry (§4 fields) and `site/src/help/articles/` (one placeholder article to prove the pipeline); articles filtered by the navigation access rule everywhere.
4. Help panel (non-modal, focus in on open and back on close) and the **Help** link in `PageHeader` when an article lists the route.
5. `/help` center (areas, client-side search) and `/help/:id`; route and nav item gated by flag `help` (`removeWith: 'T-092'`), declared like other flags (API flag registry too, if flags are declared there).
6. A test that fails on new informational `title=` attributes in `site/src` (allow-list with reasons).
7. Tests: Tip keyboard and Escape behaviour; inaccessible articles never listed, searched or rendered; Help link appears only with a matching accessible article; flag off hides center and links.

## Out of scope
- Article content (T-090, T-091, T-093–T-097); keyboard fixes on screens (T-087–T-089).

## Acceptance criteria
- [x] Scope 1–7.
- [x] `npm --prefix site run lint:css` passes.
- [x] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix site test
npm --prefix site run lint:css
tools/ci.sh
```

## Follow-ups
- Count `/help` and `/help/:id` page views: add them to `api/src/lib/usage-pages.ts` and `BEACON_ROUTES` when the `help` flag is released (T-092). Until then `site/src/usage/beacon.test.tsx` lists them in `NOT_COUNTED`.
- Existing screens use bare `<h1>`; only `PageHeader` screens (Admin, Researcher status, /help) get the Help link. T-090/T-091 should move the screens they document onto `PageHeader`.
- Remove the `title=` allow-list entries (UsageTab option, Header avatar, the 👁 markers) as screens are fixed (T-088/T-089).

## Progress log

### 2026-12-09
- Added: `Tip` (`site/src/ui/Tip.tsx`; hover-persistent, focus/tap open, Escape/blur close, `aria-describedby`), `Field tip`, glossary, article registry (`help/index.ts`, access via `canSee` and the nav registry's `help` item through `features/help.tsx`), `HelpProvider`/`HelpPanel`/`HelpLink` (in `PageHeader`), `/help` center with client-side search and `/help/:id`, one placeholder article (`about-help`, route `/help`), gallery entries, and `help` flag (API registry `removeWith: 'T-092'` + regenerated `site/src/features/flags.ts`; nav item `help` gates the route, links and articles).
- Tests: `ui/Tip.test.tsx`, `help/help.test.tsx`, `ui/no-title-attr.test.ts` (allow-list with reasons).
- Deviations: (1) `api/test/routes.test.ts` "every declared flag is used by a route" now exempts a named `SITE_ONLY_FLAGS` list (`help`: no API route exists for static help); the check still applies to all other flags. (2) API tests that enumerate flags (`flags.test.ts`, `admin.test.ts`) updated for the new flag. (3) `/help` routes are in `NOT_COUNTED` of the beacon route test (see Follow-ups).
- Verify: `npm --prefix site test` OK (162 tests), `npm --prefix site run lint:css` OK, `tools/ci.sh` OK.
