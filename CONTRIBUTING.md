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
tools/ci.sh        # deps, API typecheck/tests/bundle, site build/tests, site CSS lint, cfn-lint, tooling tests
tools/check.sh     # quick check of only the areas you changed
```

`tools/ci.sh` must pass before your change is merged. It never talks to AWS.

## How work is organized

Work is split into tickets in `tickets/` (`T-XXX-*.md`), each with a goal, scope, acceptance criteria and Verify commands. See `tickets/README.md`. Pick a ticket whose `depends` are all `done`, do only that ticket's scope, and note anything else you find under its `## Follow-ups` rather than doing it. Update the ticket's `status` and `## Progress log` when you finish.
