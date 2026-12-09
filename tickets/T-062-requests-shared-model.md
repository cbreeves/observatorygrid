---
id: T-062
title: Science requests in shared/: model, templates, requirement registry, visibility
milestone: M9 Science requests
status: todo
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
- [ ] Scope 1–6 implemented with the tests in Scope 7; astronomy-engine's license recorded.
- [ ] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test
npm --prefix site test
tools/ci.sh
```

## Follow-ups
-

## Progress log
