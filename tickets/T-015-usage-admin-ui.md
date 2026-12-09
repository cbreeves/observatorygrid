---
id: T-015
title: Admin UI Usage tab: counters and Lambda execution charts
milestone: M2 Usage
status: done
depends: [T-008, T-013]
size: M
model: sonnet
human_input: none
---
# T-015: Admin UI Usage tab: counters and Lambda execution charts

## Goal
A Usage tab in `/admin` that shows site and app usage, and Lambda execution metrics (invocation count; average, median and maximum execution time; errors) for a chosen time window and bucket size.

## Background
Design: `docs/design/usage-counting.md` §4.1 (the spec for this tab). API from T-013; the admin shell and tab pattern from T-008. The tab is shown to users with `usage:read`, with or without `admin`.

## Scope
1. **Site and app section:**
   - window: last 7 / 30 / 90 / 365 days, or custom dates;
   - bucket: day / week / month;
   - a line chart of page views and visits (with signed-in views);
   - tables of top pages, top referrer hosts, API calls by route (calls, 4xx %, 5xx %), and feature events, each with totals for the window.
2. **Lambda execution section:**
   - window: last 1 h / 3 h / 12 h / 24 h / 7 d / 30 d, or custom start and end;
   - bucket: 1 min / 5 min / 15 min / 30 min / 1 h / 6 h / 1 day;
   - a function selector (all, or one);
   - per function, a bar chart of invocations with errors overlaid, and a line chart of execution time in ms with average, median and max.
   - Buckets the window doesn't allow are disabled, with the reason as their tooltip, using the same rules as the API's `metric-window.ts` (§4.1). If the current bucket becomes invalid when the window changes, switch to the smallest valid one and say so;
   - empty buckets: count 0, durations as gaps;
   - a refresh button.
3. **Charts:** uPlot (MIT), imported only inside the lazy admin chunk (check that the main bundle doesn't contain it).
   - Times are in the browser's time zone, with the zone named on the axis.
   - Each chart has a title, axis units, a legend, and a hover readout with exact values.
   - Series colours are consistent across charts and readable on the dark theme. Average, median and max also differ by line style, not only colour.
4. **States:** loading, empty ("No invocations in this window"), and API errors (shown in place, with the selection kept). Selections are kept in the URL query, so a view can be bookmarked.
5. **Tests (Vitest):**
   - bucket enable/disable rules match the API's for a table of windows;
   - the auto-switch on window change;
   - data transformation (gaps vs zeros, time zone);
   - tab visibility for `usage:read` without `admin`;
   - URL round trip of the selections.

## Out of scope
API changes (report them under Follow-ups) and observability beyond this view.

## Acceptance criteria
- [x] Both sections as above, against the T-013 API, with the tests in Scope 5.
- [x] uPlot only in the admin chunk.
- [x] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix site test
npm --prefix site run build
tools/ci.sh
```

## Follow-ups
- Lambda charts are drawn per function and not yet exercised in a real browser against deployed data; a human should eyeball the dark-theme colours and the hover readout after the first deploy.
- The Lambda API refuses windows with a `to` in the future only past one bucket; the UI never produces them, so nothing to change.

## Progress log

### 2026-12-09 (T-015 run, continued after an interrupted one that left nothing on the branch)
- Added `site/src/admin/UsageTab.tsx` (Site and app + Lambda execution sections, tables with totals, refresh, loading/empty/error states), `usage/Chart.tsx` (uPlot wrapper: title, axis labels with units and the zone name, legend with live hover values, series differ by colour and dash), `usage/model.ts` (URL state, window and bucket rules, data transforms), `usage/metricWindow.ts` (copy of `api/src/lib/metric-window.ts`) and `usage/useQueryState.ts`. `AdminPage` gained the `Usage` tab (`usage:read`) and keeps the chosen tab in `?tab=`; CSS in `styles.css`.
- New dependency: `uplot` 1.6.32, MIT, no dependencies of its own (allowed by CLAUDE.md rule 1). Imported only in `usage/Chart.tsx`; the build shows its code and CSS only in the `AdminPage-*` chunk, not in `index-*`.
- Tests: `usage.test.tsx` (bucket rules compared with the API's own `metric-window.ts` over a table of windows and all periods, disabled reasons, auto-switch, gaps vs zeros, time zones, URL round trip and fallbacks, tab visibility, loading/empty/error, refresh). `admin.test.tsx`: the old "usage:read shows no tabs" assertion is now "no permissions show no tabs" since the Usage tab exists; Chart is mocked there (jsdom has no canvas/matchMedia).
- Deviations: none from the ticket. A custom Lambda window with no valid bucket shows the API's refusal reason and does not call the API.
- Verify: `npm --prefix site test` (48 passed), `npm --prefix site run build` (ok), `tools/ci.sh` (CI OK).
