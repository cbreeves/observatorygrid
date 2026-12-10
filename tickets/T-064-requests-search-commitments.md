---
id: T-064
title: Request search, commitments and the researcher-details endpoint
milestone: M9 Science requests
status: done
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
- [x] Scope 1–5 exist with the tests in Scope 6; the §7 access rule is tested as written.
- [x] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test
tools/ci.sh
```

## Follow-ups
- Search evaluates every published request against every train × site pair on each call (visibility is computed per site per request). Fine at hundreds of requests and a few sites; measure once real data exists and cache visibility per (request version, site) if it gets slow.
- Commitments are not limited by `observersWanted`, and a researcher who is also an observer can commit to their own request. Decide whether either should be refused.
- Researcher details use the owner's latest *approved* application; giving up researcher status (researcher-applications.md §9 item 6) isn't reflected unless the application record changes. When a "give up status" action exists, make it hide the details too.
- T-065/T-066: the UI for these endpoints (the commit dialog must show the rounded location and summary from `checkedPair` before confirming).

## Progress log

### 2026-12-10
- Implemented Scope 1–5 in `api/src/lib/request-observers.ts`, wired into the requests function (`api/src/handlers/requests.ts`):
  - `GET /api/requests/search` (observer): published requests (by-status, expired on read), the caller's trains × sites (locations decrypted in memory with the `site-location` context; a site that can't be decrypted is skipped and logged by id only), evaluated with `shared/requests`, ranked (`rankRequests`), filters `scienceCase`, `outcome`, `train`, `text` (400 on invalid values). Each result: summary fields, outcome, matching pairs, best pair with results (reasons, fixes), `researcher` = display name only when matched, else "a verified researcher", and the caller's commitment status.
  - `GET /api/requests/{id}` now serves both audiences (`auth: 'authenticated'`): the owner gets the owner view as before; an observer gets the observer view (published, or with a commitment) with the checklist per pair; a researcher without `observer` asking for someone else's request still gets 404; anyone else 403.
  - `POST /api/requests/{id}/commitments`, `PUT` (change; also settles `needs-recheck`), `POST .../commitments/withdraw`, `GET /api/requests/committed` (by-observer). Commit/change re-evaluate the pair server-side and refuse with 409 `not_matching` and the failing/unknown hard results unless it matches. Stored: display name (ProfileTable), the train's capability summary for that site, location rounded to 1° (`roundLocation`), optional window (must lie within a request window/period and end in the future), status, `committedAt`, `updatedAt`, `responses: 0` (kept across withdraw/recommit). No exact location or site name is stored.
  - `GET /api/requests/{id}/commitments` (requests:create, owner only): non-withdrawn commitments with the shared fields only (no subs, train or site ids).
  - `GET /api/requests/{id}/researcher` (observer): the 👁 fields (`OBSERVER_FIELDS`) of the owner's latest approved application plus display name, only when the caller matches now (recomputed) and the request is published or they hold a (non-withdrawn) commitment; not visible → 404, not matched → 403.
- Refactor: request storage helpers moved from `handlers/requests.ts` to `api/src/lib/requests-store.ts` (re-exported, no behaviour change); `handlers/equipment.ts` exports `readPartition` for read-only reuse; test fakes moved to `api/test/requests-fakes.ts` (now with read-only equipment/profiles/applications tables and a decrypt-only fake KMS).
- Infrastructure: seven new routes in `api.yaml` (JWE authorizer); `RequestsFunction` gets `PROFILE_TABLE` and `APPLICATIONS_TABLE`; `RequestsRole` gets `ProfileRead` (GetItem) and `ApplicationsRead` (Query, `USER#*`), both read-only and needed for display names and researcher details (no wildcard, no index). `deploy.py` bootstrap: observer routes → `observer`, `GET /api/requests/{id}` → `authenticated`, `GET /api/requests/{id}/commitments` → `requests:create`; `infrastructure/README.md` updated in step (rule 6).
- Tests: new `api/test/request-observers.test.ts` (17 tests): flag off and admin (excluded from observer) → 404/403 with nothing read; search outcomes match / match-if (unknown, with fix) / no, ranking and filters; locations never in any response, log, RequestsTable item or request sent to it; commit refused for no and match-if pairs and for other observers' sites; rounding (incl. −0 and −180) and the exact stored attribute set; windows; change, withdraw, recommit; owner-only commitments view (other researcher 404, observer 403, admin 403); needs-recheck after a confirmed edit, settled by PUT, refused if no longer matching; researcher details: matching observer gets exactly the 👁 fields, non-matching, match-if, another researcher, admin → 403, signed-out → route behind the JWE authorizer and the function returns nothing without a principal, draft/missing → 404, closed only with a held commitment, recomputed after the observer's site changes, 404 without an approved application.
- Deviations (written reasons, rule 5): existing tests were changed where this ticket changes behaviour, none were removed or loosened: `requests.test.ts` route list and permission groups now include the new routes, and "another researcher gets 404" now checks `GET /api/requests/{id}` separately (404 without `observer`, the observer view, never the owner view, with it). `iam-template.test.ts` and `tests/python/test_api_iam.py` allow `ProfileTable` and `ApplicationsTable` for `RequestsRole` and add tests that both are read-only; `tests/python/test_deploy_bootstrap.py` covers the new route requirements.
- Signed-out visitor: in production the JWE authorizer refuses before the function runs (the test asserts the route uses it); invoked without an authorizer context, the middleware answers 500 with no details. That is the existing middleware behaviour for every authorized route, not changed here.
- Human note for deployment (T-068): if `authz-bootstrap` already ran with T-063's items, `ROUTE#GET /api/requests/{id}` still requires `requests:create` (the bootstrap only puts missing items); set it to `authenticated` in the admin Routes tab. The new routes are added by running `deploy.py authz-bootstrap` again.
- Verify: `npm --prefix api test` → 679 pass, 0 fail; `tools/ci.sh` → CI OK (all steps ok).
