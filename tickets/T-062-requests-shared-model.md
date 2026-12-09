---
id: T-062
title: Science requests in shared/: model, templates, requirement registry, visibility
milestone: M9 Science requests
status: done
depends: [T-056]
size: L
model: opus
human_input: none
---
# T-062: Science requests in shared/: model, templates, requirement registry, visibility

## Goal
`shared/requests` defines requests, validates them, holds the science-case templates, and evaluates every requirement against a train–site pair to pass, fail or unknown, with a user-facing reason and a fix, including real visibility (altitude, darkness, Moon) and occultation path distance.

## Background
Design: `docs/design/science-requests.md` §3 (the request), §4 (templates), §5 (the registry; the matching definitions at the end). Inputs come from `shared/equipment` (T-056): the capability summary, site and observer profile. Unknown must never count as pass.

## Scope
1. **Model and validation** (`shared/requests/`): types and `validateRequest` for §3 (common fields, targets, the three time modes, observing constraints, location constraints, requirements with strength), all errors at once.
2. **Templates** (§4): a registry: per science case, the requirements shown with default values and strengths, the suggested time mode, help text. Custom shows none.
3. **Requirement registry** (§5): one evaluator per key returning `{ outcome, reason, fix? }`. `fix` names what to complete (`{ kind: 'item', itemId, field }`, `{ kind: 'site', siteId, field }`, `{ kind: 'profile', field }`, or `{ kind: 'add', itemKind }`). Reasons are short sentences. `limitingMag` within ±0.5 of the estimate → `unknown` (borderline).
4. **Visibility:** add **astronomy-engine** as a dependency of `shared/` (check its license is MIT at the pinned version, record it in the log, and make sure T-053's license check accepts it). For each target and window, campaign night or asap period, from the site: the time the target is above `minAltitudeDeg` while the Sun is below the `darkness` limit and the Moon constraints hold; compare with `minContinuousMin` / `minNights`. Keep it fast: sample at 5 min steps; campaign checks may sample a subset of nights and say so in the reason.
5. **Occultation path and region:** great-circle distance from a site to the path's centre line (segments), compared with the half-width, plus `travelKm` when the mount is `portable`; region box check.
6. **Matching:** `evaluateRequest(request, pairs, profile)` → per pair `{ outcome: match | match-if | no, results[] }` and the best; ranking helper (§6).
7. **Tests:** every evaluator's pass, fail and unknown (unknown from a missing field, with the right `fix`); worked visibility cases with known answers (for example a target at dec −60° never rising for a site at +50°; a transit window fully in daylight; a circumpolar target), checked against astronomy-engine examples or hand calculation in comments; path distance (inside, outside, inside only with travel); template defaults validate; ranking order.

## Out of scope
- API, storage and UI (T-063–T-067).

## Acceptance criteria
- [x] Scope 1–6 implemented with the tests in Scope 7; astronomy-engine's license recorded.
- [x] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test
npm --prefix site test
tools/ci.sh
```

## Follow-ups
- **Keep astronomy-engine's MIT notice in the bundles** (T-063/T-064 for the API, T-065/T-066 for the site): `api/build.mjs` uses `legalComments: 'none'` and the Vite build also drops the notice, so the first ticket that bundles `shared/requests` should keep third-party license notices (e.g. esbuild `legalComments: 'linked'` / a third-party notices file served with the site). Applies already to the API's other MIT dependencies.
- **Registry gaps against the §4 table:** "photometric precision" (transits) and "total integration" (deep imaging) have no registry key; the templates mention them in their help text. An occultation's "exposure ≤ 0.1 s *or* frame rate ≥ 10 fps" is modelled as `maxExposure` 0.1 s (hard) plus `frameRate` 10 fps (preferred), since requirements can't be or-ed. A design decision could add keys or an any-of group.
- **Search performance (T-064):** visibility is cached per site within one `evaluateRequest`; across requests, a long campaign costs about 30–60 ms per site (21 nights × 288 Sun samples). If search becomes slow, cache visibility per (request, site) between calls.

## Progress log

### 2026-12-09 — done
- **Model and validation** (`shared/requests/types.ts`, `validate.ts`): request types for §3 (common fields, 1–50 targets, the three time modes, observing and location constraints, requirements with strength); `validateRequest(input, now)` returns every error at once, keyed by path. Cross-checks: `visibility` may only be hard and `availability` only preferred; `occultationPath`/`region` requirements need `location.path`/`location.region` and vice versa; `minContinuousMin` must fit in some window; `minNights` within the campaign.
- **Templates** (`templates.ts`): one per science case with requirements, defaults and strengths per §4, the suggested time mode (and alternatives, baselines/margins, asap hours, cadence), default observing constraints, observers wanted and help text; Custom has none. `templateDraft(case)` gives a deep copy for the wizard. Visibility isn't listed in templates: `evaluateRequest` always evaluates it, as hard.
- **Requirement registry** (`registry.ts`): an evaluator for all 22 keys of §5 returning `{ outcome, reason, fix? }`; reasons are short sentences; `limitingMag` within ±0.5 of the estimate is `unknown` (borderline). Unknown never counts as pass.
- **Visibility** (`visibility.ts`): astronomy-engine, 5-min sampling (plus the span's end). Sun geometric altitude below −18°/−12° (or no limit), target altitude (J2000 → horizon, refracted) above max(request minimum or airmass, site horizon or horizon profile at the azimuth), and the Moon limits while the Moon is up. Windows: longest continuous run vs `minContinuousMin`, observable windows listed. Campaign: nights from local mean noon; over 21 nights, 21 nights spread evenly are checked and scaled, and the reason says so. Asap: observable start within `withinHours` of publishing (period checked up to 14 days).
- **Path and region** (`geo.ts`): spherical great-circle distance to the centre-line segments (cross-track, or to the nearer end), half-width, then uncertainty, then `travelKm` with a portable mount; region box with antimeridian wrap.
- **Matching** (`match.ts`): `evaluateRequest(request, pairs, profile, { now })` → per pair `match | match-if | no` with results, and the best pair (outcome, then preferred passed, then fewer unknown hard). `rankRequests` (outcome, priority, preferred passed, soonest window) and `soonestStart`.
- **Tests** (`shared/test/requests-validate.test.ts`, `requests-visibility.test.ts`, `requests-registry.test.ts`, 45 tests): every evaluator's pass and fail, and unknown with its fix where a missing field can cause one (filters, mono, imageScale, fovMin, spectroscopy, autoguiding, region and visibility only use required fields, so they are tested never to be unknown in their test names; apertureMin is unknown only without optics). Visibility worked cases: dec −60° never rises at +50° (max alt −20°); a June-noon window fails on darkness; Polaris circumpolar (alt 50 ± 0.74° at +50°, checked at 49° and 51.5°); horizon profile; continuous coverage short (dark from about 17:58 UTC); Moon separation/illumination checked against astronomy-engine's own Moon position; a 181-night campaign losing the June nights (Sun's midnight depth −16.6° at +50°); a target at the Sun's solstice position; asap. Path distances (inside, outside, inside only with travel, across the antimeridian) by hand (1° = 111.195 km); template defaults validate in each suggested mode; ranking order.
- **astronomy-engine:** `shared/` now has one dependency, **astronomy-engine 2.1.19** (pinned exactly, `shared/package-lock.json`), license **MIT** (package.json `"license": "MIT"` and the MIT notice "Copyright (c) 2019-2023 Don Cross" in `astronomy.js`), source https://github.com/cosinekitty/astronomy. MIT is on the allowed list; T-053's `licenses` check finds `shared/package-lock.json` automatically and passes (`check_licenses.py --npm shared`: 1 npm package OK).
- **Tooling:** `tools/ci.sh` gains a `shared deps` step (npm ci in `shared/` when its lockfile changes) and `tools/check.sh` runs it for the api and site areas; `shared/package.json` description and CLAUDE.md's layout line no longer say "no dependencies". Checked that esbuild (api) and Vite (site) both resolve astronomy-engine from `shared/node_modules` when bundling `shared/requests`.
- **Deviations:** a fifth fix kind `{ kind: 'train', trainId, field }` for `unattended`, which is a train field, not an item, site or profile field. A request filter `clear` (unfiltered train or luminance) for the templates' "clear". Results carry an optional `windows` (visibility: observable window indices) for the commit dialog.
- **Verify:** `npm --prefix api test` → 508 pass, 0 fail; `npm --prefix site test` → 170 passed; `tools/ci.sh` → CI OK (licenses: 196 npm + 193 python packages OK).

