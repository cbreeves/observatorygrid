# ObservatoryGrid — rules for every session (interactive and headless)

ObservatoryGrid (observatorygrid.space) is an online marketplace where amateur astronomers share telescope time with researchers. This monorepo holds the public React site, the TypeScript Lambda API, and the CloudFormation templates that host them on AWS. Work is done through tickets in `tickets/`.

## Hard rules
1. **Licensing** (`LICENSING.md`). Original code is Apache-2.0; original articles in `site/src/posts/` are CC BY 4.0; images, logos and branding are covered by neither and need their own license or permission statement. Every new dependency must be compatible with distributing the code under Apache-2.0: Apache-2.0, MIT, MIT-0, BSD-2/3-Clause, ISC, 0BSD, Zlib, Python-2.0, CC0-1.0, Unlicense, BlueOak-1.0.0, or MPL-2.0 (as an unmodified dependency). `tools/allowed-licenses.json` is the machine-readable copy of this list, used by the `licenses` CI step; the two change together. **Not allowed:** GPL, AGPL, LGPL, SSPL, BUSL, proprietary, and anything with non-commercial or no-modification terms. Anything unclear → stop and set the ticket to `blocked`. **One exception** (approved by the human, `docs/design/frame-analysis.md` §5): GPL or LGPL programs and their data files may be installed in the frame-analysis container image (`analysis/`) **only as separate executables that our code runs as a subprocess**: never imported, linked or bundled into our code, the site or the API; never committed to the repository; and the image is never distributed outside the AWS account. Each one is named in that section with its version, license and credit line (currently ASTAP's command-line solver and its star database, Siril's `siril-cli`, and FFmpeg's `ffmpeg`). AGPL and non-commercial terms stay excluded, with **one named exception**: Gaia DR3 data (ASTAP's D50 star database in that image, and the test extract `analysis/test/fixtures/gaia_dr3_m67.csv`), licensed CC BY-NC 3.0 IGO with the credit "ESA/Gaia/DPAC", is admitted for non-commercial use by the human's decision of 2026-12-09 (T-079; `docs/design/frame-analysis.md` §5). **Before ObservatoryGrid charges for anything** (pay-per-use downloads or any other fee), ESA's written authorisation (requested from data.licences@esa.int on 2026-12-09) must be recorded in `analysis/THIRD-PARTY.md`. AAVSO VSP comparison sequences are accepted provisionally by the human's decision of 2026-12-10 (T-102, T-119; `analysis/THIRD-PARTY.md`), pending AAVSO's written answer, which must be recorded before ObservatoryGrid charges for anything. Every other non-commercially licensed source (e.g. HyperLEDA) stays excluded. Code reused from another project keeps its original copyright and license notice, and its source is named in the ticket log. Third-party images, fonts and data need a recorded license before they are committed.
2. **Never deploy and never touch AWS.** Sessions do not run `infrastructure/deploy.py` steps other than `lint` and `--dry-run`, and do not run `aws` commands that read or change account state. Deploying is done by the human, through a `human_input: required` ticket. A ticket that cannot be verified without AWS says so and is set to `blocked` with the exact commands the human must run. Running `local-infra/` against the local emulators is allowed; its guard (`local-infra/guard.py`) refuses to reach AWS.
3. **Security and privacy.** No secrets, keys, tokens, account IDs or personal data in the repository, logs, test fixtures or ticket logs. Never log tokens, passwords, JWE contents or profile data. IAM policies stay least-privilege; never widen one (`*` actions or resources, public buckets, open CORS) to make something work: set the ticket to `blocked` and explain instead. The only exceptions are those a design document in `docs/design/` approves by name and the ticket repeats (currently: `cloudwatch:GetMetricData` on `*` for `UsageReadFunction`, `docs/design/usage-counting.md` §4.1; `ce:GetCostAndUsage` and `ce:GetCostForecast` on `*` for `CostsFetchFunction`, `docs/design/platform-costs.md` §4; `ecr:GetAuthorizationToken` on `*` for the analysis `ExecutionRole` and in the `ecr.api` endpoint policy for that role, `docs/design/frame-analysis.md` §6); each one carries a comment saying why next to it in the template. Changes to authentication, the authorizer, KMS, Cognito or IAM need tests that cover the failure paths (expired, tampered, missing, wrong audience).
4. **No sudo.** If a system package or tool is missing, set the ticket to `blocked` and name it. Python tooling goes into `tools/.venv` (`tools/python-requirements.txt`).
5. **Never weaken tests to make them pass** (no deleting or skipping tests, and no loosening checks, lint rules or ignored cfn-lint checks without a written reason in the ticket log).
6. **Keep the deploy docs in step.** `infrastructure/deploy.py` and `infrastructure/README.md` describe the same steps; a change to one updates the other in the same ticket.
7. **Written content and data belong to their authors.** Don't write, rewrite or publish articles in `site/src/posts/` unless the ticket asks for exactly that. Never commit astronomical observations, FITS files or research data (`LICENSING.md`: their rights are defined separately).
8. Unfinished user-visible features stay unreachable from the site's navigation and routes (behind a flag or an unlinked route) so any green build can be deployed.

## Layout
```
site/            React + Vite single-page app; blog posts are HTML fragments in site/src/posts/,
                 registered in site/src/posts/index.ts
api/             TypeScript Lambda handlers (src/handlers), shared code (src/lib), node tests (test/),
                 bundled by build.mjs into dist/<handler>/index.mjs
shared/          plain TypeScript used by both api/ and site/ (researcher form rules), imported by relative
                 path; one dependency, astronomy-engine (shared/node_modules); its tests (shared/test) run with `npm --prefix api test`
infrastructure/  CloudFormation templates and deploy.py (see its README)
analysis/        frame-analysis container image (Dockerfile; GPL tools only under rule 1's exception,
                 THIRD-PARTY.md), its own venv (bootstrap.sh, requirements.txt) and tests (test/)
design/          design assets (app icon)
tests/python/    tests of the repo tooling (tools/)
tools/           env.sh, ci.sh, check.sh, bootstrap-venv.sh, bootstrap-security.sh, security and license
                 checks (security-checks.sh, scan-secrets.sh, check_licenses.py), tickets/ (runner and board)
tickets/         ticket files + runs/ (gitignored logs)
```

## Toolchain
- Node.js 24 or newer with npm (the API bundles for `node24`; its tests use `--experimental-strip-types`). `tools/env.sh` finds Node on PATH or under nvm, fnm or volta.
- Python 3.12 with venv support. `tools/bootstrap-venv.sh` puts `cfn-lint`, Checkov, Bandit and pip-licenses into `tools/.venv`.
- The AWS CLI is used only by the human, for deployment.

## Build & test
- `source tools/env.sh` sets up PATH (Node, `tools/.venv/bin`, `tools/bin`). Once per machine, `tools/bootstrap-security.sh` installs the pinned Gitleaks and OSV-Scanner into `tools/bin` (SHA-256 checked); `tools/bootstrap-venv.sh` installs Checkov, Bandit and pip-licenses.
- `tools/ci.sh` is the single gate: prerequisites, `npm ci` where lockfiles changed, API typecheck, tests and bundle, site build, `notices` (every bundled npm package has its licence text in the bundle's third-party notices, `tools/check_notices.py`), cfn-lint, the tooling's Python tests, and four blocking security steps: `secrets` (Gitleaks on the working tree, `.gitleaks.toml`), `iac-security` (Checkov on the templates, skips with reasons in `.checkov.yaml` or inline), `python-security` (Bandit on `tools/`, `local-infra/`, `deploy.py`; `# nosec <ID>: <reason>`) and `licenses` (every npm and Python dependency against `tools/allowed-licenses.json`; per-version exceptions with reasons in `tools/license-exceptions.json`). **It must pass before a ticket is marked done.** It prints one line per step (failures show their errors); the full output is in `build/ci.log`. It never talks to AWS.
- `tools/security.sh` is the on-demand dependency vulnerability report (OSV-Scanner, pinned by `tools/bootstrap-security.sh`): a table on screen, `build/security/osv.json` and `summary.txt`. It is **not** part of `tools/ci.sh`, which only prints its last summary as a final `security report:` line, and it never blocks. A finding to fix becomes a ticket; ticket sessions don't act on the report unless their ticket says so. Allow-listed advisories go in `osv-scanner.toml` with a reason and a review date.
- **While iterating, use `tools/check.sh`**, not `tools/ci.sh`: it checks only the areas you changed (`api`, `site`, `infrastructure`, `tools`, `licenses`; the secrets scan always runs), or `--area AREA` / `--all`, in seconds. Run `tools/ci.sh` when the work is complete (normally once or twice per ticket).
- Per package: `npm --prefix api test`, `npm --prefix api run typecheck`, `npm --prefix api run build`, `npm --prefix site run build`, `npm --prefix site run dev`.

## Code style
- TypeScript in strict mode; keep `noUnusedLocals`/`noUnusedParameters` clean. No `any` in new code without a comment saying why.
- API handlers return errors through `api/src/lib/http.ts`; configuration comes from `api/src/lib/config.ts` (environment), never hard-coded ARNs, regions or account IDs.
- Every new behaviour in `api/` gets a test in `api/test/`. Tests never call AWS: inject or stub the clients.
- CloudFormation: parameters and `!Ref`/`!GetAtt` instead of literals; every new template passes cfn-lint, and `deploy.py`/`infrastructure/README.md` learn about it (rule 6).
- New tooling scripts and their tests start with an `SPDX-License-Identifier: Apache-2.0` comment.
- Site UI follows `docs/design/ui.md`: build screens from `site/src/ui` primitives and the tokens; stylelint enforces them (`npm --prefix site run lint:css`).

## Ticket protocol (headless runs follow this exactly)
You are given a ticket file `tickets/T-XXX-*.md`.
1. Read the ticket, this file, and the documents it references. Check that every ticket in `depends` has `status: done`. If not, set `status: blocked`, log why, and stop.
2. Do **only** the ticket's scope. Put anything else you notice under the ticket's `## Follow-ups` section instead of doing it.
3. Iterate with `tools/check.sh`. When the work is complete, run the ticket's **Verify** commands and `tools/ci.sh`. All must pass.
4. Update the ticket file:
   - frontmatter `status:` → `done`, or `blocked` (needs a human: missing package, missing data, deployment or AWS access, unclear requirement, license question)
   - tick the acceptance criteria you met, and append an entry to `## Progress log`: date, what was done, verification commands and results, deviations from the ticket, and any blockers with what the human must do.
5. Commit everything with message `T-XXX: <ticket title>` (only when `done`; for `blocked`, commit useful partial work as `T-XXX (partial): ...` only if `tools/ci.sh` still passes, otherwise leave changes uncommitted and say so in the log).
6. End with a 3–5 line summary as your final message.

Never edit other tickets' status. Ideas for new tickets go only under Follow-ups.
