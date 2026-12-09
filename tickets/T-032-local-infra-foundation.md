---
id: T-032
title: Local infrastructure foundation: SAM, emulators, generator
milestone: M5 Local infrastructure
status: done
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
- [x] `local-infra/up.sh` brings up the emulators and SAM; `curl localhost:3000/api/auth/providers` reaches the auth function (an error from an unseeded emulator is fine).
- [x] The generator and guard tests pass in `tools/ci.sh`.
- [x] `tools/ci.sh` passes.

## Verify
```bash
local-infra/up.sh & sleep 120; curl -s -o /dev/null -w '%{http_code}\n' localhost:3000/api/auth/providers; local-infra/down.sh
tools/ci.sh
```

## Follow-ups
- T-033: the user pool id, client id and client secret ARN in `env.json` are placeholders (`LOCAL_IMPORTS` in `generate.py`); the seed must write the real Moto ids into `.generated/env.json` (the guard accepts any value for them). `API_ID` is `local-api`.
- `up.sh` prints "unseeded" until T-033; `mail.sh`, `smoke.sh` and the Vite proxy are T-034.
- The distro's docker-compose 1.29 cannot recreate containers (`KeyError: 'ContainerConfig'`) and has no `up --wait`; scripts always `down` first and poll health themselves. Newer `docker compose` also works (lib.sh picks it).

## Progress log

### 2026-12-09 (completed after an interrupted run; nothing had been committed)
- Added `local-infra/`: `compose.yaml` (Moto, Moto gap shim in the Moto image, local-kms; pinned by digest; ports on 127.0.0.1; network `og-local`; health checks), `moto_gap_shim.py` (from the T-031 prototype, plus a bind-address argument and `moto` as an allowed upstream), `generate.py` (template.yaml, tables.json, env.json, csp.json, and routes.json for the Routes seed), `env.sh`, `guard.py`, `lib.sh` (every script sources env.sh and runs the guard), `up.sh`, `down.sh`, `reset.sh`, `bootstrap.sh`, `requirements.txt` (aws-sam-cli 1.174.1, Apache-2.0). `api/build.mjs --watch`. `.gitignore` entries. CLAUDE.md rule 2 sentence.
- Generator: uses cfn-lint's loader; unknown resource types and unknown properties of translated types are errors naming the resource; IAM roles, log groups, stage and Lambda permissions are listed as deliberately ignored (not simulated, design §2).
- Tests: `tests/python/test_local_generate.py` (functions, env vars, routes with auth, tables, GSIs, CSP, unknown type/property/import/authorization type fail) and `tests/python/test_local_guard.py` (real endpoints, credentials, profile, tokens, region, config files, generated env.json). They run in `tools/ci.sh` without Docker.
- Verify: `local-infra/up.sh` (about 100 s the first time incl. building SAM's emulation image), `curl localhost:3000/api/auth/providers` -> 200 `{"providers":[]}` (auth function, real run in a Lambda container); `GET /api/me` without a token -> 401 from the authorizer; `local-infra/down.sh` leaves no containers, port 3000 or watcher. `tools/ci.sh`: CI OK (51 python tests).
- Deviations: (1) no named volume: Moto is memory-only and the design (§2.2) says local-kms must not keep keys either; every `up` starts empty. (2) Functions run on the host's architecture (x86_64 here) instead of arm64: arm64 containers need qemu, which is not installed (no sudo); the bundle is plain JS, so behaviour is the same. (3) `compose.yaml` has no `name:` key (docker-compose 1.29); the project name `og-local` comes from `-p`. (4) The generator also writes `routes.json` (route, function, authorizer), not asked for, for T-033's Routes seed.
