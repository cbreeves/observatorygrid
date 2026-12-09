---
id: T-051
title: Share researcher rules and the email preview between API and site
milestone: M7 Follow-ups
status: todo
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
- [ ] The rules live only in `shared/`, used by both sides; the site has no copy of the email text; the endpoint is tested and seeded by bootstrap.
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
