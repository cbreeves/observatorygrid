---
id: T-053
title: Blocking security and license checks in CI
milestone: M7 Follow-ups
status: todo
depends: []
size: M
model: opus
human_input: none
---
# T-053: Blocking security and license checks in CI

## Goal
`tools/ci.sh` fails on committed secrets, CloudFormation misconfigurations, insecure Python tooling code, and any dependency whose license isn't on CLAUDE.md rule 1's allow-list. These checks are deterministic, so a ticket fails only for its own changes.

## Background
Decided 2026-12-09. Snyk isn't used: it's a commercial service that needs an account and sends dependency data out. Use open-source tools that run locally and need no sudo (CLAUDE.md rule 4):

| Check | Tool | License | Install |
| --- | --- | --- | --- |
| Secrets in the working tree | Gitleaks | MIT | pinned release binary, SHA-256 verified, into `tools/bin/` |
| CloudFormation misconfiguration | Checkov | Apache-2.0 | `tools/python-requirements.txt` (pinned) |
| Python tooling code (`tools/`, `local-infra/`, `infrastructure/deploy.py`) | Bandit | Apache-2.0 | `tools/python-requirements.txt` (pinned) |
| npm licenses (`api/`, `site/`, any other `package-lock.json`) | license-checker-rseidelsohn | BSD-3-Clause | `npx` at a pinned version, or a dev dependency of the package it checks |
| Python licenses (`tools/`, `local-infra/` requirements) | pip-licenses | MIT | `tools/python-requirements.txt` (pinned) |

Vulnerability scanning of lockfiles is non-deterministic and is **not** blocking. That's T-054.

## Scope
1. **Install:** check each tool's license from its own repository or package metadata at the pinned version, and record it in the log (rule 1); stop and set `blocked` if any differs from the table. `tools/bootstrap-security.sh` (SPDX header) downloads the pinned Gitleaks release for linux-x64, checks its SHA-256 against a value in the script, and installs it to `tools/bin/` (gitignored). `tools/bootstrap-venv.sh` installs the new Python requirements. `tools/env.sh` puts `tools/bin` on `PATH`. The `ci.sh` prerequisites step reports a missing tool and the command to install it. If downloads aren't possible from a session, set `blocked` and say so.
2. **Gitleaks:** scan the working tree (`gitleaks dir`, not history) with `.gitleaks.toml` at the root: the default rules plus an allow-list only for known fake values in test fixtures. Each allow-list entry carries a comment with the reason. Run it once over the full git history too, and record the result in the log (report anything found, never print a secret's value).
3. **Checkov:** `infrastructure/*.yaml` and `local-infra/` templates, framework `cloudformation`. Fix findings where the fix is a safe template change that doesn't widen anything; the log lists the template changes, which take effect only at the next deploy (rule 2). Skip the rest in `.checkov.yaml`, or inline `checkov:skip=<ID>:<reason>`, each with a written reason (rule 5). The approved `cloudwatch:GetMetricData` on `*` (usage-counting.md §4.1) is a documented skip.
4. **Bandit:** on the Python tooling, at medium severity and confidence or higher. Fix findings or mark them `# nosec <ID>: <reason>`.
5. **Licenses:** both checkers read the allow-list from **one** file, `tools/allowed-licenses.json`, generated from rule 1: Apache-2.0, MIT, MIT-0, BSD-2-Clause, BSD-3-Clause, ISC, 0BSD, Zlib, Python-2.0, CC0-1.0, Unlicense, BlueOak-1.0.0, MPL-2.0. Check all dependencies, dev ones included (rule 1 says every new dependency).
   - SPDX `OR` expressions pass if any branch is allowed; `AND` expressions need every part.
   - MPL-2.0 is noted as "unmodified dependency only" in the output.
   - Unknown or missing licenses fail.
   - Per-package exceptions live in `tools/license-exceptions.json`, each with a reason and the package version. A package whose license can't be decided means `blocked` (rule 1), not an exception.
6. **Gates:** add steps `secrets`, `iac-security`, `python-security` and `licenses` to `tools/ci.sh`, one line each like the other steps. In `tools/check.sh`:
   - the `infrastructure` area runs Checkov;
   - the `tools` area runs Bandit;
   - a lockfile or requirements change runs the license check;
   - `secrets` always runs (it's fast).

   Update `tests/python` where they assert the step list.
7. **Docs:** CLAUDE.md's "Build & test" mentions the new steps and `tools/bootstrap-security.sh`; `CONTRIBUTING.md` likewise; the rule-1 paragraph of CLAUDE.md points at `tools/allowed-licenses.json` as the machine-readable list (and says the two must change together).

## Out of scope
- Vulnerability scanning (T-054).
- Changing IAM policies to satisfy Checkov by widening anything (rule 3). Any finding that would need it is a documented skip or a follow-up.

## Acceptance criteria
- [ ] The five checks run in `tools/ci.sh` (and in `check.sh` as in Scope 6) and pass on the current tree; every skip, `nosec`, allow-list entry and exception has a written reason.
- [ ] Tool licenses verified and recorded in the log; tools installed without sudo, pinned, with Gitleaks' checksum verified.
- [ ] Planting a fake AWS key in a temporary file makes `ci.sh` fail at `secrets` (try it, then remove it; say so in the log). The same for a dependency with a GPL license in a scratch `package.json` against the license checker.
- [ ] `tools/ci.sh` passes.

## Verify
```bash
tools/bootstrap-security.sh
tools/ci.sh
```

## Follow-ups
-

## Progress log
