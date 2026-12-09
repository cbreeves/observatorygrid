# Local infrastructure

Runs the whole app on one machine, with no AWS account or credentials: the site, the API with its
authorizer, sign-in (including TOTP), the admin UI, researcher applications, usage counting and feature
flags. Design: [docs/design/local-infra.md](../docs/design/local-infra.md). Nothing here can reach AWS:
every script sources `env.sh` (dummy credentials, emulator endpoints) and `guard.py` refuses to go on
otherwise. Mail is captured, never sent.

## Prerequisites

- Docker, usable by your user (`docker info` works), and about 3 GB of disk for images.
- Python 3.12 with venv, and Node.js 24+ (as for the rest of the repo; `tools/env.sh` finds Node).
- Network on the first run: images are pulled and SAM CLI is installed into `local-infra/.venv` (`bootstrap.sh`, no sudo).
- Optional, for `up.sh --https`: [`mkcert`](https://github.com/FiloSottile/mkcert) (run `mkcert -install` once).

## Commands

```
local-infra/up.sh [--no-sam] [--flags off] [--https]
                    start the emulators, generate the SAM template, seed, build the API and the site
                    (both rebuilt on change), run SAM local on :3000 and the site on :5173. Stays in the
                    foreground; Ctrl-C stops it. --no-sam: emulators and seed only. --flags off: every
                    feature flag off. --https: https://localhost:5173 (mkcert certificate)
local-infra/down.sh   stop everything. All data is lost (the emulators keep it in memory only)
local-infra/reset.sh  down, then up again with a fresh seed (arguments go to up.sh)
local-infra/mail.sh   list captured emails, newest first; `mail.sh <n>` shows one
local-infra/smoke.sh  end-to-end checks of the running stack, each printing ok or FAILED
local-infra/.venv/bin/python local-infra/seed.py --dry-run   print what the seed would create
```

Open <http://localhost:5173>. The site is the **production build** served by `vite preview`, rebuilt
when you save (reload the page), not the Vite dev server: it sends the production security headers
(CSP and the rest, read from `infrastructure/hosting.yaml` through `.generated/csp.json`), so a CSP
violation shows up in the browser console here too; the dev server's inline refresh script and
websocket would be blocked by that policy. `/api` is proxied to SAM local, and unknown paths fall back
to `index.html`. `site/vite.local.config.ts` is the config.

`smoke.sh` expects a freshly reset stack: it submits and approves an application for `user`, so a
second run fails at the submission. It turns the `usage-counting` flag off and on again.

## Users

Password for all: `Local-dev-1!` (addresses use the reserved `.test` domain).

| User | Roles | Notes |
| --- | --- | --- |
| `admin@observatorygrid.test` | `admin` | real TOTP MFA; `up.sh` prints the secret. Compute a code with `seed.totp()` (command printed by `up.sh`) or use an authenticator app |
| `reviewer@observatorygrid.test` | `reviewer` (`researchers:review`) | |
| `researcher@observatorygrid.test` | `researcher` | approved application |
| `applicant@observatorygrid.test` | none | pending application |
| `user@observatorygrid.test` | none | |

The TOTP secret (the emulator gives every user the same one) is kept in `.generated/seed-state.json`.
Moto accepts any confirmation or reset code; there are no verification emails.

## Synthetic Lambda metrics

`seed.py --metrics` (run by `up.sh`) puts **synthetic** per-minute `Invocations`, `Duration` and
`Errors` for the last 7 days for every function, so the Usage tab's Lambda charts have data. The numbers
are generated from a daily curve and a hash, not measured; the emulator answers p50 with the average.

## What isn't simulated

- **IAM**: emulators accept any credentials, so a missing or too-broad permission only shows up in AWS.
- **Social sign-in** (Google, Facebook, Apple) and the hosted UI: the providers list is empty.
- **Edge**: no CloudFront (caching, throttling, headers set at the edge), no API Gateway throttling,
  authorizer caching or access logs. The CSP is the same; HSTS is left out (browsers ignore it on http).
- Things the emulators don't check, so only unit tests and AWS do: a wrong `SECRET_HASH`, wrong
  confirmation or reset codes, unknown-user errors from `ForgotPassword`, token revocation and global
  sign-out, an unknown SES configuration set, real percentiles, DynamoDB TTL deletion.
- **MFA fallback:** not needed; the TOTP flow runs for real.

## Things to know

- **Cookies.** The session cookie is `__Host-` and `Secure`. Chrome and Firefox accept it on
  `http://localhost`; Safari does not. Use one of those, or `up.sh --https` (with `mkcert` installed).
  Without `mkcert`, `--https` stops and says so.
- **Header case.** SAM local passes request headers with their original case, API Gateway (HTTP API)
  lower-cases them. `sam_local.py` is `sam` with that fixed; `up.sh` runs it.
- **`env.json`** (`.generated/`) carries the local-kms key ARNs, the pool and client ids, and the other
  per-start values; Moto's ids are random on every start, so the seed rewrites it.
- **Feature flags.** The seed turns every flag on for everyone, including `researchers`, although the
  local researcher notice version may still be a draft (the admin Features tab would refuse that);
  `--flags off` seeds none.
- **Ports:** 5001 (emulators), 4599 (KMS), 3000 (API), 5173 (site).

## Adding things

- **Routes, tables, functions, environment variables:** nothing. `generate.py` reads
  `infrastructure/api.yaml`; a Python test (`tests/python/test_local_generate.py`) fails in CI if it
  can't translate something.
- **Authorization data** (permissions, roles, route requirements): add the seeds to
  `infrastructure/deploy.py`; the local seed imports the same constants. Local-only roles and users
  are in `seed.py`.
- **A new emulator gap:** extend `moto_gap_shim.py` (and `docs/design/local-infra.md` §2.2).
