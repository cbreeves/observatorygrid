---
id: T-004
title: deploy.py authz-bootstrap step
milestone: M1 Authorization
status: done
depends: [T-001]
size: M
model: sonnet
human_input: none
---
# T-004: deploy.py authz-bootstrap step

## Goal
You can make yourself the first admin, and recover from a lockout, with one idempotent command:
`python3 infrastructure/deploy.py authz-bootstrap --admin-email <you>`.

## Background
Design: `docs/design/authorization.md` §6. CLAUDE.md rule 2: the session writes and tests this step but never runs it against AWS. Tests use a fake `aws` executable.

## Scope
1. `infrastructure/deploy.py`, step `authz-bootstrap` with `--admin-email`. Using the AWS CLI only, as the other steps do, and honouring `--dry-run`:
   - read the table name from the API stack's `AuthzTableName` output, and the user pool from the identity stack;
   - find the user by email (`list-users --filter 'email = "..."'`). Stop if there is none, or if the user has no TOTP MFA (`admin-get-user` → `UserMFASettingList` lacks `SOFTWARE_TOKEN_MFA`), saying what to do;
   - create the Cognito group `admin` if missing;
   - put, without overwriting existing items: `PERM#admin`, the role grant `admin → admin`, and the route requirements from §6 (`GET /api/profile`, `PATCH /api/profile`, `GET /api/me` → `authenticated`; every `/api/admin/*` route found in `api.yaml` → `admin`);
   - add the user to `admin`, set their `tokensValidAfter` to now, write an audit entry (actor `bootstrap`), and bump `CONFIG/VERSION`.
   Running it twice changes nothing the second time, except a new audit entry and `tokensValidAfter`.
2. `infrastructure/README.md`: a section for the step (when to run it: right after the `api` step that ships T-003, and as lockout recovery). Keep README and script in step (CLAUDE.md rule 6).
3. `tests/python/test_deploy_bootstrap.py`: run the step with a fake `aws` on PATH that records its arguments and returns canned JSON. Check:
   - the commands issued;
   - refusal without MFA;
   - refusal for an unknown email;
   - idempotence (conditional puts);
   - that `--dry-run` issues no mutating command.

## Out of scope
Running it (T-009) and usage seeds (T-013 adds them).

## Acceptance criteria
- [x] The step works as described, under test with the fake `aws`.
- [x] The README section matches the script.
- [x] `tools/ci.sh` passes.

## Verify
```bash
tools/.venv/bin/python -I -m unittest discover -s tests/python -t tests/python -p 'test_deploy_bootstrap.py'
tools/ci.sh
```

## Follow-ups
- T-003: compare `tokensValidAfter` (ms) with the token's `iat` (seconds) using matching units.
- T-005/T-009: rerun `authz-bootstrap` after the API gains `/api/admin/*` routes, so they get their `admin` requirement.

## Progress log

### 2026-12-09
- Added `authz-bootstrap` (`--admin-email`) to `infrastructure/deploy.py`, a README section (§7) and the `--admin-email` option row, and `tests/python/test_deploy_bootstrap.py` (fake `aws` on PATH; checks commands, no-MFA and unknown-email refusal, conditional puts on re-run, dry-run issues no mutating command).
- Verify: `tools/.venv/bin/python -I -m unittest discover -s tests/python -t tests/python -p 'test_deploy_bootstrap.py'` → 9 OK; `tools/ci.sh` → CI OK. Never run against AWS.
- Decisions: `tokensValidAfter` is written in epoch **milliseconds** (the unit of `AuthzStore`'s clock); T-003's authorizer must compare in the same unit (token `iat` is in seconds). `--review` is refused (no change sets); `--dry-run` still runs the read-only lookups. Existing items are detected by the `ConditionalCheckFailedException` of `attribute_not_exists(pk)` puts. No `/api/admin/*` routes exist in `api.yaml` yet, so none are written until T-005 adds them; rerun the step after that deploy.
