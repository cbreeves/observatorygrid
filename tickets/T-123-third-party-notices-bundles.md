---
id: T-123
title: Third-party licence notices in the API and site bundles
milestone: M17 Follow-ups and hardening
status: done
depends: []
size: M
model: opus
human_input: none
---
# T-123: Third-party licence notices in the API and site bundles

## Goal
The distributed API bundles and site build carry the licence notices their MIT/BSD/ISC dependencies require.

## Background
Source: T-062 #1. `api/build.mjs` bundles with `legalComments: 'none'`, and the site build ships no notices file, so the copyright and permission notices that MIT, BSD and ISC require are dropped. This is licensing compliance (CLAUDE.md rule 1). Read the full text of each source follow-up in that ticket's `## Follow-ups` section before starting.

## Scope
1. Generate a third-party notices file for each bundle from the dependencies actually bundled (e.g. esbuild's `legalComments: 'external'` or a metafile-driven generator for the API; a Vite/Rollup-based generator or a script over the bundle's module list for the site). Include each package's licence text and copyright lines; for MPL-2.0 packages, say where the source is.
2. Ship them: the site's notices at a stable URL (e.g. `/third-party-notices.txt`) linked from the footer or `/legal`, the API's next to each bundle in `dist/<handler>/`.
3. Add a CI check (in the `licenses` step or the build) that fails if a bundled package is missing from its notices file.
4. Record the approach in `LICENSING.md`. Any new tool dependency must pass the licence check.

## Out of scope
- Anything not listed above: put it under Follow-ups.

## Acceptance criteria
- [x] Every bundled third-party package appears with its licence text in the shipped notices.
- [x] The site links to its notices.
- [x] A CI check guards it; `LICENSING.md` updated; `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api run build && npm --prefix site run build
tools/ci.sh
```

## Follow-ups
- `tools/third-party-notices/overrides.json` is keyed by package name, not version: if a later version of an overridden package changes licence, the override would still be used as long as the package ships no LICENSE file. If that matters, key it by `name@version` like `tools/license-exceptions.json` (the declared licence is still printed from the package, and the `licenses` step still checks it).
- The site's notices file is about 30 KB and the API's about 70 KB per handler (the Apache-2.0 text is written once per bundle). If Lambda package size ever matters, the handlers could share one notices file in a layer; not needed now.

## Progress log

### 2026-12-10
Nothing from the interrupted run had been saved (the branch held only the base commit), so this run did the whole ticket.

Done:
- `tools/third-party-notices.mjs` (+ `.d.mts` types): runs inside the builds and adds no new dependency. It takes the modules the bundler actually used (esbuild metafile inputs; Rollup chunk modules) and maps each to its npm package (the directory after the last `node_modules/`). For each package it writes the name@version, declared licence, source URL, copyright lines and full licence text: the LICENSE/LICENCE/COPYING file, else an override, else a `/*! … */`/`@license`/`@preserve` comment in the bundled files. It also includes Apache `NOTICE` files and, for MPL-2.0, where the source code form is. Packages with identical texts share one copy. A package with no text fails the build. It also writes `build/notices/<id>.json` (the raw module list) for the check.
- API: `api/build.mjs` uses the esbuild plugin (`metafile: true`) and writes `dist/<handler>/THIRD-PARTY-NOTICES.txt` for all 16 handlers. `cloudformation package` zips the whole directory, so the file ships. Old `api-*` lists are removed on each build. Watch mode (local-infra) regenerates the notices on every rebuild.
- Site: a Vite plugin in `vite.config.ts` (and `vite.local.config.ts` for local runs) emits `third-party-notices.txt` to the build output, which `deploy.py site` syncs as it is, so it is served at `/third-party-notices.txt`. The footer links to it ("Third-party notices", a plain `<a>`, since it's a static file and not a route), with a test in `site/src/legal/PolicyLinks.test.tsx`.
- Packages that ship no licence text, found by the build guard: `@aws-sdk/credential-provider-http`, `@aws-sdk/credential-provider-login` and `@aws-sdk/nested-clients` (Apache-2.0, from the aws-sdk-js-v3 repository) use the LICENSE that `@aws-sdk/core` from the same repository ships. `wildcard` (MIT) and `mime-match` (ISC) use the "License(s)" section of their READMEs. All five are in `tools/third-party-notices/overrides.json` with the reason. `astronomy-engine` ships no LICENSE file, but its MIT notice comes from the `@preserve` comment in its source.
- CI check: the new `notices` step in `tools/ci.sh`, right after the site build, runs `tools/check_notices.py`. It derives the bundled packages from `build/notices/*.json` on its own and fails if a package has no entry with licence text in its bundle's notices file, or if a notices file or module list is missing or older than its bundle. `CLAUDE.md`'s build section names the step. 15 tests are in `tests/python/test_third_party_notices.py`: the generator through its CLI with fixture packages (licence file, comment, scoped, nested, MPL, NOTICE, missing text, repository override), and the check's failure paths.
- `LICENSING.md`: new section "Third-party notices in the bundles".

Results: the API notices cover 43 distinct packages across the handlers (for example, `requests` has 33, including astronomy-engine), and the site's cover 21 (React, react-router, Uppy, qrcode, uPlot, …; the site does not bundle astronomy-engine).

Verification: `npm --prefix api run build && npm --prefix site run build` passed. `tools/check.sh --all` passed. `tools/ci.sh` passed (CI OK; notices: 17 bundles, every bundled package has its licence text; python tests 241; licenses 220 npm + 209 python OK).

Deviations: the check is its own `notices` CI step after the site build, not part of `licenses`, because it needs the built bundles. No new tool dependency was added, so the `licenses` step has nothing new to check.
