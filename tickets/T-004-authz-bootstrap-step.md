---
id: T-004
title: deploy.py authz-bootstrap step
milestone: M1 Authorization
status: todo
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
- [ ] The step works as described, under test with the fake `aws`.
- [ ] The README section matches the script.
- [ ] `tools/ci.sh` passes.

## Verify
```bash
tools/.venv/bin/python -I -m unittest discover -s tests/python -t tests/python -p 'test_deploy_bootstrap.py'
tools/ci.sh
```

## Follow-ups
-

## Progress log
