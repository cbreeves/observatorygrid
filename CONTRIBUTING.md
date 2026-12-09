# Contributing to ObservatoryGrid

Thanks for your interest. By contributing you agree that your code is released under the Apache License 2.0, and original written content under CC BY 4.0 (see `LICENSING.md`).

## Rules

1. **Licensing.** New dependencies must be compatible with Apache-2.0 distribution (Apache-2.0, MIT, BSD, ISC, 0BSD, Zlib, CC0, MPL-2.0 unmodified, ...). No GPL, AGPL, LGPL, SSPL, BUSL, or non-commercial terms. Images, fonts and data need a recorded license. If you are unsure, ask first.
2. **No secrets or personal data** in the repository, logs or tests. IAM stays least-privilege.
3. **Deployment is not part of a change.** Pull requests never deploy; the maintainer runs `infrastructure/deploy.py`.
4. **Tests are required** for API behaviour, and are never weakened to make them pass.
5. **Keep `infrastructure/deploy.py` and `infrastructure/README.md` in step.**

`CLAUDE.md` has the full text of these rules.

## Building and testing

```bash
tools/bootstrap-security.sh   # once: the pinned Gitleaks and OSV-Scanner into tools/bin (SHA-256 checked)
tools/ci.sh        # deps, API typecheck/tests/bundle, site build/tests, site CSS lint, cfn-lint, tooling tests,
                   # and the security and license checks: secrets, iac-security, python-security, licenses
tools/check.sh     # quick check of only the areas you changed
```

The security and license steps are blocking. `secrets` runs Gitleaks over the working tree (`.gitleaks.toml`); `iac-security` runs Checkov on the CloudFormation templates (`.checkov.yaml`, or an inline `checkov:skip=<ID>:<reason>`); `python-security` runs Bandit on the Python tooling (`# nosec <ID>: <reason>`); `licenses` checks every npm and Python dependency against `tools/allowed-licenses.json`, the machine-readable form of the licensing rule above, with per-version exceptions and their reasons in `tools/license-exceptions.json`. Every skip or exception needs a written reason.

`tools/ci.sh` must pass before your change is merged. It never talks to AWS.

### Dependency vulnerability report (not blocking)

```bash
tools/security.sh   # OSV-Scanner over every lockfile and requirements file; needs network (sends package names and versions to osv.dev)
```

It prints a table (package, version, advisory, severity, fixed version) and writes `build/security/osv.json` and `summary.txt`. It exits 0 whenever the scan ran, even with findings. `tools/ci.sh` only prints the last summary as a final `security report:` line and is never affected by it, so a new advisory cannot fail unrelated work. A vulnerability worth fixing becomes its own ticket; ticket sessions don't act on the report unless their ticket says so. An advisory that doesn't apply to us can be listed in `osv-scanner.toml` with a reason and a review date.

## How work is organized

Work is split into tickets in `tickets/` (`T-XXX-*.md`), each with a goal, scope, acceptance criteria and Verify commands. See `tickets/README.md`. Pick a ticket whose `depends` are all `done`, do only that ticket's scope, and note anything else you find under its `## Follow-ups` rather than doing it. Update the ticket's `status` and `## Progress log` when you finish.
