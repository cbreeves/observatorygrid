---
id: T-053
title: Blocking security and license checks in CI
milestone: M7 Follow-ups
status: done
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
- [x] The five checks run in `tools/ci.sh` (and in `check.sh` as in Scope 6) and pass on the current tree; every skip, `nosec`, allow-list entry and exception has a written reason.
- [x] Tool licenses verified and recorded in the log; tools installed without sudo, pinned, with Gitleaks' checksum verified.
- [x] Planting a fake AWS key in a temporary file makes `ci.sh` fail at `secrets` (try it, then remove it; say so in the log). The same for a dependency with a GPL license in a scratch `package.json` against the license checker.
- [x] `tools/ci.sh` passes.

## Verify
```bash
tools/bootstrap-security.sh
tools/ci.sh
```

## Follow-ups
- Lock the Python tooling's transitive versions (e.g. a hashed constraints file for `tools/.venv` and `local-infra/.venv`). Only the direct requirements are pinned, so a fresh venv can pick up newer transitive releases, and the version-exact entries in `tools/license-exceptions.json` would then need re-checking.
- S3 access logs for `SiteBucket`/`ArtifactsBucket` (needs a log bucket) and WAF on the CloudFront distribution (a cost decision): both are documented Checkov skips (CKV_AWS_18, CKV_AWS_68) for now.
- Bandit only covers `tools/`, `local-infra/` and `deploy.py` as scoped; `tests/python/` is not scanned.

## Progress log

### 2026-12-09: blocked: three dependency licenses need a decision (rule 1)
**Done** (all uncommitted, see the end):
- **Tools, pinned, licenses checked at the pinned version:** Gitleaks 8.30.1 (MIT: `LICENSE` at tag v8.30.1, also inside the release tarball), Checkov 3.4.14 (Apache-2.0: `LICENSE` at tag 3.4.14, PyPI metadata), Bandit 1.9.4 (Apache-2.0: `LICENSE` at tag 1.9.4, PyPI metadata), pip-licenses 6.0.1 (MIT: `LICENSE` in the repo, PyPI `License-Expression: MIT`), license-checker-rseidelsohn 5.0.1 (BSD-3-Clause: npm metadata and the package's `LICENSE`). All match the table. Note: its `--version` prints 4.4.2, a stale string upstream; `package.json` and the lockfile say 5.0.1.
- `tools/bootstrap-security.sh` downloads `gitleaks_8.30.1_linux_x64.tar.gz` and checks SHA-256 `551f6fc8…f2470eb` (from the release's checksums.txt; the full value is in the script) before installing to `tools/bin/` (gitignored), no sudo. Checkov, Bandit and pip-licenses are pinned in `tools/python-requirements.txt`; the npm checker is pinned with its lockfile in `tools/license-checker/` (a private package of its own, so its install has integrity hashes and doesn't touch the api/site lockfiles). `tools/env.sh` puts `tools/bin` on PATH; the `ci.sh` prerequisites step reports a missing gitleaks and names `tools/bootstrap-security.sh`.
- **secrets:** `tools/scan-secrets.sh` runs `gitleaks dir` with `.gitleaks.toml` (default rules) over exactly the files git would commit (tracked, or untracked and not ignored), with redacted output. There are no allow-list entries because nothing needed one. **Full history:** `gitleaks git --log-opts=--all` over all 170 commits found nothing.
- **iac-security:** Checkov on `infrastructure/*.yaml` and `local-infra/` (no committed CFN templates there; its SAM template is generated from api.yaml). 11 kinds of finding. None had a safe fix that doesn't widen anything or go against a design decision, so **no template behaviour changed** (only comments were added, so there is nothing new to deploy). Skips: in `.checkov.yaml`, for every resource of the type: CKV_AWS_115 (reserved concurrency), 116 (DLQ, all sync), 117 (VPC), 173 (env-var CMK, no secrets in env), 158 (log-group CMK, would need a wider key policy). Inline `checkov:skip`: CKV_AWS_28 AuthTable (no backups by design, authorization.md), CKV_AWS_119 UsageTable (no personal data, AWS-owned key per usage-counting.md), CKV_AWS_149 WebClientSecret, CKV_AWS_18 SiteBucket/ArtifactsBucket, CKV_AWS_68 and CKV_AWS_86 Distribution (access logs would record IPs, usage-counting.md). Checkov raised **no** finding on the approved `cloudwatch:GetMetricData` on `*`, so it needs no skip. Checkov counts the first directory twice when given several `--directory` options, so it runs once per directory.
- **python-security:** Bandit (medium/medium) on the 12 tracked or new `.py` files in `tools/`, `local-infra/` and `infrastructure/deploy.py`. 6× B310 (`urlopen`) in `local-infra/{smoke,mail,moto_gap_shim,spike/moto_gap_shim}.py`, fixed by refusing anything but an http(s) base or upstream URL before use (the shims previously checked only the host, and `file://localhost/…` would have passed), plus `# nosec B310: <reason>`. Bandit warns that the words after `# nosec <ID>:` aren't test ids; `tools/security-checks.sh` filters only those lines.
- **licenses:** `tools/check_licenses.py` (with tests in `tests/python/test_check_licenses.py`, 22 tests) reads `tools/allowed-licenses.json` (rule 1's list) and `tools/license-exceptions.json`. npm: license-checker-rseidelsohn on every package-lock.json git sees (api, site, tools/license-checker), dev dependencies included; guessed (`*`), missing or UNLICENSED count as unknown. Python: pip-licenses `--from=all` on `tools/.venv` and `local-infra/.venv`, using the PEP 639 expression, then SPDX-parseable metadata, then classifiers (all must hold). The family names "BSD"/"Apache Software License" are pinned to one SPDX id from the dist-info license files, read by the script in a fixed order because pip-licenses' own pick varied between runs. SPDX OR passes if any branch does, AND needs all, and `WITH` is its own term. MPL-2.0 users are printed as notes ("unmodified dependency only"). Exceptions record package, version, the declared value they match (so they lapse when it changes), the decided license and a reason: 9 entries, each checked against the license text: argparse 3.0.4 (npm), aiohappyeyeballs, contextlib2, defusedxml, typing_extensions (PSF-2.0 = part of the allowed Python-2.0 text), regex (Apache-2.0 AND CNRI-Python, also part of Python-2.0), ply 3.11 (BSD-3 file headers), python-dateutil (Apache-2.0 AND BSD-3-Clause), cookiecutter (BSD-3-Clause file). **Please confirm the PSF-2.0/CNRI-Python reading** when you review.
- **Gates:** `tools/ci.sh` adds `secrets` (right after prerequisites), `iac-security`, `python-security`, `license tool deps`, `local-infra venv` and `licenses`. `tools/check.sh` always runs `secrets`, runs Checkov in `infrastructure`, Bandit in `tools`, and a new `licenses` area on lockfile, requirements or license-list changes. No test in `tests/python` asserted the step list.
- **Docs:** CLAUDE.md (rule 1 → `tools/allowed-licenses.json`, change both together; Build & test; layout; toolchain), CONTRIBUTING.md.
- **Acceptance experiments:** a fake AWS key (AWS's documentation-style value, split in the shell so it is never in the tree) in `planted-fake-key.txt` made `tools/ci.sh` stop at `FAILED secrets` with the value redacted. The file was then removed. A scratch `package.json` with a `GPL-3.0-only` dependency: `tools/check_licenses.py --npm <scratch>` exited 1 naming it, and the scratch dir was removed. The test suite repeats both cases with a stand-in checker.

**Deviations:**
- `tools/tickets/tickets.py`: `SHARED_IGNORED` now also symlinks `tools/bin` and `local-infra/.venv` into worktrees. Without it every new worktree would fail the new prerequisites check, and would install SAM CLI for the license check.
- `tools/check.sh` maps `local-infra/*.py` to the `tools` area (Bandit and the Python tests cover them).
- **Shared venv:** `tools/.venv` in this worktree is a symlink to the main checkout's venv, so `tools/bootstrap-venv.sh` installed checkov, bandit and pip-licenses (and their dependencies) **there**. The change only adds packages; cfn-lint is at 1.62.0. Other worktrees' bootstrap will just re-run pip against their own requirements.

**Verification:** `tools/bootstrap-security.sh`: OK (installed, then "already in tools/bin"). `tools/ci.sh`: every step passes up to `licenses` (api/site, cfn-lint, python tests 113 OK, secrets 299 files clean, iac-security 132 passed/0 failed/7 skipped, python-security clean). Then **`FAILED licenses`** with exactly these three:
1. `text-unidecode` 1.3, in `local-infra/.venv` (aws-sam-cli → cookiecutter → python-slugify → text-unidecode, an unconditional dependency): licensed **GPL-2.0-or-later OR Artistic-1.0-Perl**. Neither is on the list.
2. `spdx-exceptions` 2.5.0: **CC-BY-3.0**, and
3. `spdx-ranges` 2.1.1: **MIT AND CC-BY-3.0**. Both are dependencies of license-checker-rseidelsohn itself (SPDX data files).

**Blocked: the human must decide (rule 1: GPL is not allowed, CC-BY-3.0 isn't on the list).** These are dev-only tools that are never deployed or distributed with the site or API. Options:
- (a) Approve per-version exceptions. Add three entries to `tools/license-exceptions.json`: `{"ecosystem":"python","package":"text-unidecode","version":"1.3","declared":"UNKNOWN","license":"GPL-2.0-or-later OR Artistic-1.0-Perl","reason":"…"}`, `{"ecosystem":"npm","package":"spdx-exceptions","version":"2.5.0","declared":"CC-BY-3.0",…}` and `{"ecosystem":"npm","package":"spdx-ranges","version":"2.1.1","declared":"(MIT AND CC-BY-3.0)",…}`, with your reason. Then run `tools/ci.sh`.
- (b) Exclude dev-only tool environments from the check (local-infra/.venv, tools/license-checker). This changes the ticket's scope ("dev ones included").
- (c) For the npm checker: run it through `npx` at the pinned version instead of a lockfile (the ticket allows this), so its own dependencies aren't in any checked lockfile. text-unidecode would still need (a) or (b).

After deciding, run `tools/bootstrap-security.sh` **in the main checkout** as well, so the runner can symlink `tools/bin` into future worktrees.

**Not committed:** `tools/ci.sh` doesn't pass (the `licenses` step), so per the protocol all changes stay uncommitted in this worktree (branch `ticket/T-053`).

### 2026-12-09: human decision (unblocks the ticket)
- **Licenses (option c + one exception):** run license-checker-rseidelsohn through `npx` at the pinned version (5.0.1) instead of the `tools/license-checker/` lockfile, so the checker's own dependencies (`spdx-exceptions`, `spdx-ranges`) are not in any checked lockfile; remove `tools/license-checker/`. Add **one** versioned exception to `tools/license-exceptions.json` for `text-unidecode` 1.3 (python, `local-infra/.venv`, via aws-sam-cli → cookiecutter → python-slugify; declared `GPL-2.0-or-later OR Artistic-1.0-Perl`) with the reason: "dev-only dependency of AWS SAM CLI in the local-infra tool environment; never deployed, bundled or distributed with the site or API (human decision 2026-12-09)". No other exceptions for these.
- **PSF-2.0 / CNRI-Python reading confirmed:** both are part of the allowed Python-2.0 license text; keep those exceptions as written.
- After the change: `tools/ci.sh` passes, then mark the ticket done. The human runs `tools/bootstrap-security.sh` in the main checkout afterwards (already noted).

### 2026-12-09: done (human decision applied)
- **npm checker via npx:** `tools/check_licenses.py` now runs `npx --yes --prefer-offline license-checker-rseidelsohn@5.0.1` (`NPM_CHECKER_VERSION`, BSD-3-Clause as verified above); `tools/license-checker/` is removed, along with its `license tool deps` step in `tools/ci.sh` and its entries in `tools/check.sh`. Comments in `tools/security-checks.sh` and `tools/bootstrap-security.sh` updated. The test's stand-in checker is passed as a command list (same assertions). The checker's own dependencies (`spdx-exceptions`, `spdx-ranges`) are no longer in any checked lockfile. npx fetches the pinned package into the npm cache on first use (network once).
- **One new exception** in `tools/license-exceptions.json`: `text-unidecode` 1.3 (python, declared `UNKNOWN`, license `GPL-2.0-or-later OR Artistic-1.0-Perl`) with the human's reason. No other exceptions added. PSF-2.0/CNRI-Python entries kept as confirmed.
- **Re-ran the GPL experiment** with the real npx checker: scratch dir with a `GPL-3.0-only` dependency → `tools/check_licenses.py --npm <scratch>` exit 1 naming `gplpkg@1.0.0`; scratch removed.
- **Verification:** `tools/bootstrap-security.sh`: OK (gitleaks 8.30.1 already in tools/bin). `tools/ci.sh`: **CI OK**, every step ok: secrets 296 files clean; python tests 113 OK; iac-security 132 passed / 0 failed / 7 skipped; python-security 12 files clean; licenses 195 npm + 193 python packages OK.
- **For the human:** run `tools/bootstrap-security.sh` in the main checkout so the runner can symlink `tools/bin` into future worktrees. The template changes in this ticket are comments only (Checkov skips), so nothing new needs deploying.
