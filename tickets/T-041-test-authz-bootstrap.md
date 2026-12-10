---
id: T-041
title: Test deploy.py authz-bootstrap
milestone: M7 Follow-ups
status: done
depends: []
size: S
model: sonnet
human_input: none
---
# T-041: Test deploy.py authz-bootstrap

## Goal
`deploy.py authz-bootstrap` has tests, so a wrong unit or key in what it writes fails CI instead of locking out the first admin.

## Background
T-009 follow-up. Bootstrap wrote `tokensValidAfter` in milliseconds while the authorizer compares it with the token's `iat` in seconds (fixed in commit 66247d1). Every token looked stale and the admin got 403 everywhere. Nothing tested it because the Python step and the TypeScript authorizer only meet in DynamoDB.

## Scope
1. `tests/python/test_deploy_bootstrap.py` (SPDX header): run the `authz-bootstrap` step with `subprocess.run` stubbed (no AWS), feeding canned outputs for the reads it makes (stack outputs, user lookup, MFA check, route listing).
2. Assert on the commands it would run:
   - `tokensValidAfter` is an integer of epoch **seconds**, within a few seconds of `time.time()`;
   - the user is added to group `admin`;
   - every `/api/admin/*` route from `infrastructure/api.yaml` gets `ROUTE#… permissions = [admin]`; the bootstrap's authenticated, researcher, usage and review routes get theirs;
   - writes are `put_if_absent` (conditional) for seeds, and the audit put is conditional on `attribute_not_exists(pk)` and paired with the `CONFIG/VERSION` bump in one transaction;
   - it refuses when the user has no MFA, and with `--review`.
3. Failure paths: user not found, stack output missing → `DeployError`, no write commands run.
4. If testing needs a small seam in `deploy.py` (for example an injectable runner), keep behaviour identical and `deploy.py --help`/`--dry-run` unchanged.

## Out of scope
- Changing what bootstrap seeds.
- Running anything against AWS (CLAUDE.md rule 2).

## Acceptance criteria
- [x] The tests in Scope 2–3 exist and pass; reverting `tokensValidAfter` to milliseconds makes one fail (say so in the log).
- [x] `tools/ci.sh` passes.

## Verify
```bash
tools/.venv/bin/python -m pytest tests/python -q 2>/dev/null || python3 -m unittest discover -s tests/python
tools/ci.sh
```

## Follow-ups
-

## Progress log

### 2026-12-09
- `tests/python/test_deploy_bootstrap.py` already ran the step against a fake `aws` executable (earlier tickets) and covered seeds, conditional puts, routes, no-MFA, unknown user, `--review`, `--dry-run` and idempotence. Added: `tokensValidAfter` is an integer within 5 s of `time.time()` (seconds), user added to group `admin`, audit put + `CONFIG/VERSION` bump in one transaction with `attribute_not_exists(pk)`, and missing stack output (api or identity) fails with no writes. The fake now fails a missing output instead of crashing.
- No seam in `deploy.py` needed; it is unchanged.
- Mutation check: changing `deploy.py` to `int(now.timestamp() * 1000)` makes `test_tokens_valid_after_is_epoch_seconds` fail (reverted).
- Verify: `python3 -m unittest discover -s tests/python` → 76 tests OK (pytest is not in the venv, so the fallback ran). `tools/ci.sh` → CI OK.
