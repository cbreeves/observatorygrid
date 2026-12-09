---
id: T-051
title: Share researcher rules and the email preview between API and site
milestone: M7 Follow-ups
status: done
depends: [T-037, T-038]
size: M
model: opus
human_input: none
---
# T-051: Share researcher rules and the email preview between API and site

## Goal
The researcher form's validation rules exist once and both the API and site use them; the Researchers tab's email preview is rendered by the API, so the site keeps no copy of the email text.

## Background
Follow-ups from T-021 and T-022; decided 2026-12-09 ("shared package"). Today the site has a copy of the API's application rules (`rules.test.tsx` guards lists and limits, not logic) and a copy of `api/src/lib/researcher-email.ts` for the preview (a test checks the wording still appears in the API template). Depends on T-037 (the application form) and T-038 (the Researchers tab), which move the same files.

## Scope
1. **`shared/`** at the repo root: plain TypeScript, no runtime dependencies, Apache-2.0 SPDX headers, its own `tsconfig.json`. Move the researcher application rules (fields, lists, limits and the validation functions) there from `api/src/lib/researcher-application.ts`; the API and the site import them by relative path. Make sure: esbuild bundles it into the API handlers; Vite allows it (`server.fs.allow`) and bundles it; both typechecks include it; `tools/check.sh` treats a change under `shared/` as touching both `api` and `site`; `tools/ci.sh` needs no new install step. Update CLAUDE.md's Layout block.
2. Delete the site's copy and its drift test; keep (or move) the behaviour tests so the rules are tested once, in `shared/`, and each side has a test that it uses them.
3. **Email preview endpoint:** `POST /api/researcher-applications/{id}/email-preview` (body: the decision being drafted) returns `{ subject, text }` rendered by `researcher-email.ts`, with no side effects. It's a review route: flag `researchers`, permission `researchers:review`, and `deploy.py authz-bootstrap` seeds its requirement (keep `deploy.py` and `README.md` in step, rule 6; extend T-041's bootstrap test if it exists by then). The Researchers tab calls it (debounced) instead of rendering its own copy; delete the site copy and its wording test.
4. Tests: the endpoint (permission, flag off → 404, unknown id → 404, each decision type), and the tab showing the API's preview.

## Out of scope
- Sharing anything else.

## Acceptance criteria
- [x] The rules live only in `shared/`, used by both sides; the site has no copy of the email text; the endpoint is tested and seeded by bootstrap.
- [x] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test
npm --prefix site test
tools/ci.sh
```

## Follow-ups
- Deployment (human): the new route `POST /api/researcher-applications/{id}/email-preview` needs the API stack deployed and then `infrastructure/deploy.py authz-bootstrap --admin-email …` run again, so its `researchers:review` requirement is written. Until then the authorizer has no requirement for the route and the tab's preview shows an error (deciding still works).
- `site/src/admin/usage/metricWindow.ts` is still a copy of `api/src/lib/metric-window.ts`; it could move to `shared/` the same way (out of scope here).

## Progress log

### 2026-12-09
- **`shared/`** (new): `researcher-application.ts` holds the form's lists, limits, fields and validation, moved unchanged from `api/src/lib/researcher-application.ts` (Apache-2.0 SPDX header, no imports); `tsconfig.json` (ES2023 + DOM lib, no Node types, so the code stays usable in both runtimes); `package.json` with only `"type": "module"` (no dependencies, nothing to install). `api/src/lib/researcher-application.ts` keeps only the lifecycle rules (§3), which only the API uses; the ticket listed the form rules, so the lifecycle stayed put.
- **Wiring:** API imports `../../../shared/researcher-application.ts`; esbuild bundles it (checked in `dist/researcher/index.mjs`). `api/tsconfig.json` includes `../shared`; `npm --prefix api run typecheck` also runs `tsc -p ../shared`; `npm --prefix api test` also runs `../shared/test/*.test.ts`. Site imports `../../../shared/researcher-application`; `site/tsconfig.json` includes `../shared` (not `shared/test`); `vite.config.ts` and `vite.local.config.ts` set `server.fs.allow` to the workspace root plus `../shared` (checked: the dev server serves `shared/…` with 200 and other repo files with 403); the build bundles it. `tools/check.sh` treats `shared/*` as touching `api` and `site`. `tools/ci.sh` needs no change. CLAUDE.md Layout updated. `tests/python/test_local_seed.py` and a comment in `local-infra/seed.py` now point at the shared file.
- **Tests:** the form-rule tests moved from `api/test/researcher-application.test.ts` to `shared/test/researcher-application.test.ts` (15 tests; the 7 lifecycle tests stay in the API). Deleted `site/src/researcher/rules.ts` and its drift test `rules.test.ts`. New: the API handler refuses and normalizes forms exactly as the shared `validateApplication` does (`api/test/researcher.test.ts`); the site form shows the shared lists and calls the shared validator (`ResearcherPage.test.tsx`).
- **Email preview:** `POST /api/researcher-applications/{id}/email-preview` (flag `researchers`, `researchers:review`) reads the draft with the same parser as a decision (`readDecision`, factored out of `decide`), finds the application (404 if unknown) and returns `{ subject, text }` from `researcher-email.ts`, using the same `decisionEmail` helper as the email that is sent. No writes, email, audit, event counts or logs. Added to `api.yaml`, `deploy.py` `BOOTSTRAP_REVIEW_ROUTES`, `infrastructure/README.md` (rule 6), T-041's `tests/python/test_deploy_bootstrap.py`, and the route table in `docs/design/researcher-applications.md`. Tests: permission (403 even for admin), flag off → 404, unknown id → 404, malformed id → 400, invalid drafts → 400, each decision type (approve; reject edit with and without message; after_days with and without days; banned) equal to the email the decision then sends, word for word; no side effects; name fallbacks.
- **Researchers tab:** `emailPreview` and its wording test deleted. The tab asks the API for the preview 300 ms after the last change to the draft (stale replies dropped), shows "Loading the preview…" until it arrives and an error note if it fails; the internal note is never sent. Tests: the tab shows the API's rendering, no request for half-typed messages, each terms option sends the right draft, loading and error states. Existing tests now find the decision POST by its path (the preview is also a POST).
- Deviation: in `decide`, the decision's terms and message are now validated before `version` (same codes; a body bad in both ways now reports the terms first).
- Verify: `npm --prefix api test` → 388 pass, 0 fail; `npm --prefix site test` → 17 files, 143 tests pass; `tools/ci.sh` → CI OK (cfn-lint, 91 Python tests included).
- Not deployed (rule 2); see Follow-ups for the bootstrap re-run the new route needs.
