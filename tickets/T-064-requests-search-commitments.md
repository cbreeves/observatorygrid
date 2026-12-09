---
id: T-064
title: Request search, commitments and the researcher-details endpoint
milestone: M9 Science requests
status: todo
depends: [T-063, T-057]
size: L
model: opus
human_input: none
---
# T-064: Request search, commitments and the researcher-details endpoint

## Goal
Observers search every published request and get, for each, whether and how their equipment matches (with reasons and fixes); they can commit with a matching train and site, and withdraw; researchers see commitments to their requests; researcher details reach only matching observers.

## Background
Design: `docs/design/science-requests.md` §6 (search, commitments), §7 (access rule, which is binding: `researcher-applications.md` §9.1), §2 decisions 2–3 (what's shown and shared). Evaluation from `shared/requests` (T-062); the caller's equipment from `EquipmentTable` (T-057).

## Scope
1. **Search** `GET /api/requests/search` (`auth: 'observer'`, `flag: 'requests'`): load published requests (`by-status`), load the caller's trains, sites (decrypting locations in memory with the `site-location` context) and profile, evaluate, rank (§6), filter (science case, outcome, train, text). Return per request: summary fields, outcome, matching pairs, the best pair's results (reasons, fixes), and the researcher's display name **only** when matched ("a verified researcher" otherwise). Never return location values.
2. **Detail** `GET /api/requests/{id}` for observers (published only, or with a commitment): the request and per-pair checklists.
3. **Commitments:** `POST /api/requests/{id}/commitments` `{ trainId, siteId, window? }`: re-evaluate server-side and refuse unless that pair matches (409 with reasons); store display name, the train's summary snapshot, site latitude/longitude **rounded to 1°** (computed here; never store exact values in `RequestsTable`), window, status. `PUT` to change train/site/window (re-evaluated), `POST .../withdraw`. No `delivered` status or deliver endpoint: responses replace them (`docs/design/request-responses.md`, T-072); store a `responses` count (0) on the commitment for T-072 to maintain. `GET /api/requests/committed` (mine, via `by-observer`).
4. **Researcher view** `GET /api/requests/{id}/commitments` (owner only): all commitments with the shared fields.
5. **Researcher details** `GET /api/requests/{id}/researcher`: the 👁 fields of the owner's approved application, only to an observer who matches the request now (recomputed) and while it's published or they hold a commitment.
6. **Tests** (authorization failure paths, rule 3): flag off; non-observer (admin via exclusion) → 403; search outcomes for match, match-if (unknown) and no; locations never in any response or log; commit refused for a non-matching or unknown pair; rounding at 1° (and exact values not stored: inspect the stored item); withdraw; owner-only commitments view; **researcher details: matching observer OK; non-matching observer, another researcher, signed-out visitor → 403/404**; needs-recheck after an edit.

## Out of scope
- UI (T-065, T-066).

## Acceptance criteria
- [ ] Scope 1–5 exist with the tests in Scope 6; the §7 access rule is tested as written.
- [ ] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test
tools/ci.sh
```

## Follow-ups
-

## Progress log
