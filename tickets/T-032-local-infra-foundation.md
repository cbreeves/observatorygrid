---
id: T-032
title: Local infrastructure foundation: SAM, emulators, generator
milestone: M5 Local infrastructure
status: todo
depends: [T-031]
size: M
model: sonnet
human_input: none
---
# T-032: Local infrastructure foundation: SAM, emulators, generator

## Goal
`local-infra/up.sh` starts the chosen emulators and `sam local start-api` from a SAM template generated from `infrastructure/api.yaml`, and it can never reach AWS.

## Background
Design: `docs/design/local-infra.md` §4 (generator), §5 (safety), §6 (running), and §2.1 (the stack chosen by T-031). Keep everything in `local-infra/`. `infrastructure/` is read, never changed (except as Scope 6 says for CLAUDE.md).

## Scope
1. `local-infra/.venv`: SAM CLI pinned in `local-infra/requirements.txt`, created by `local-infra/bootstrap.sh`; gitignored.
2. `local-infra/compose.yaml`: the emulators from §2.1, pinned images, network `og-local`, a named volume for data, health checks.
3. `local-infra/generate.py`: writes `.generated/template.yaml`, `tables.json`, `env.json` and `csp.json` as in §4. Use `cfn-lint`'s loader for the CloudFormation tags. Anything in `api.yaml` it can't translate is an error naming the resource, never silently skipped.
4. `tests/python/test_local_generate.py`: every function, route (with its auth), table, GSI and environment variable in `api.yaml` appears in the output, and an unknown resource type fails. It runs in `tools/ci.sh` without Docker.
5. **Safety:**
   - `local-infra/env.sh`: dummy credentials, `AWS_PROFILE`/`AWS_SESSION_TOKEN` unset, and every `AWS_ENDPOINT_URL_<SERVICE>` set;
   - `local-infra/guard.py`, called by every script before any SDK or CLI call: it refuses unless every endpoint is `localhost`/`127.0.0.1`/a compose service and the credentials are the dummies;
   - a test of the guard.
6. **CLAUDE.md rule 2,** one added sentence: "Running `local-infra/` against the local emulators is allowed; its guard (`local-infra/guard.py`) refuses to reach AWS."
7. **Scripts:**
   - `up.sh`: compose up, wait for health, generate, build the API with esbuild in watch mode (add a `--watch` flag to `api/build.mjs`), and `sam local start-api --docker-network og-local --env-vars .generated/env.json --port 3000`;
   - `down.sh`;
   - `reset.sh`.
   Seeding is T-033; until then `up.sh` prints that the stack is unseeded.
8. `.gitignore`: `local-infra/.venv/`, `local-infra/.generated/`.

## Acceptance criteria
- [ ] `local-infra/up.sh` brings up the emulators and SAM; `curl localhost:3000/api/auth/providers` reaches the auth function (an error from an unseeded emulator is fine).
- [ ] The generator and guard tests pass in `tools/ci.sh`.
- [ ] `tools/ci.sh` passes.

## Verify
```bash
local-infra/up.sh & sleep 120; curl -s -o /dev/null -w '%{http_code}\n' localhost:3000/api/auth/providers; local-infra/down.sh
tools/ci.sh
```

## Follow-ups
-

## Progress log
