---
id: T-034
title: Local site, mailbox, metrics and smoke test
milestone: M5 Local infrastructure
status: done
depends: [T-033]
size: M
model: sonnet
human_input: none
---
# T-034: Local site, mailbox, metrics and smoke test

## Goal
`local-infra/up.sh` also serves the site with the same security headers as production, captured mail can be read, the Usage tab has data, and one command checks the whole local stack end to end.

## Background
Design: `docs/design/local-infra.md` §2 (hosting, SES, CloudWatch rows), §6 (scripts, cookies), §7 (smoke test).
Since this ticket was written, T-031's spike changed the design (§2.2 supersedes earlier text: Moto for Cognito with TOTP, local-kms, the gap shim, no persistent volume; only `COGNITO_JWKS_URI`, no `COGNITO_ISSUER`). From T-033's follow-ups:
- `smoke.sh` takes over T-033's ad-hoc check: sign in as each seeded user (the admin through the TOTP challenge, using `seed.totp()` and the secret in `.generated/seed-state.json`), then `GET /api/me`.
- `local-infra/README.md` also lists: SAM local's header-case gap and `sam_local.py`; that `env.json` carries the local-kms key ARNs; that the seed turns `researchers` on for everyone although the local notice may be a draft; `seed.py --dry-run`.

## Scope
1. **Site dev server:** a Vite config used for local runs (for example `site/vite.local.config.ts`, or a mode of the existing config). It sets:
   - `/api` proxied to `http://127.0.0.1:3000`;
   - response headers from `.generated/csp.json` (the CSP and security headers in `hosting.yaml`), so CSP violations show up locally;
   - the SPA fallback.
   `up.sh` starts it on :5173. `up.sh --https` serves HTTPS with a locally trusted certificate if `mkcert` is available, and otherwise explains how.
2. **`local-infra/mail.sh`:** lists captured emails (newest first), and shows one with `mail.sh <n>`.
3. **Synthetic Lambda metrics:** `seed.py` (T-033) gains `--metrics`, run by `up.sh`. It puts 7 days of plausible per-minute invocations, durations and errors for each function, so the Usage tab's Lambda charts have data, labelled synthetic in the README.
4. **`local-infra/smoke.sh`:** the checks in §7, each printing ok/FAILED, with a non-zero exit on any failure.
5. **`local-infra/README.md`:**
   - prerequisites;
   - the commands;
   - the users;
   - what isn't simulated (§2: IAM, social sign-in, edge);
   - the MFA fallback if any;
   - browser notes (cookies);
   - how to add things: nothing, for routes and tables (generated); seeds in `deploy.py` for authorization data.
6. Root `README.md`: a line pointing to `local-infra/`.

## Acceptance criteria
- [x] Site on :5173 talks to the local API; CSP headers present (`curl -I`).
- [x] `mail.sh` shows a decision email after the smoke test's approval.
- [x] `smoke.sh` passes on a fresh `reset.sh`.
- [x] `tools/ci.sh` passes.

## Verify
```bash
local-infra/reset.sh && local-infra/up.sh & sleep 180; local-infra/smoke.sh; local-infra/down.sh
tools/ci.sh
```

## Follow-ups
- `smoke.sh` is not re-runnable on the same stack (the application submission fails the second time); a `--reuse` mode could use a fresh sign-up instead.
- The site is served as a watched production build (`vite preview`), because the production CSP blocks the Vite dev server's inline refresh script and websocket; there is no hot reload. A local-only relaxed-CSP dev mode could be added if wanted.
- Moto keeps no SES send time, so `mail.sh` shows no date.

## Progress log
- 2026-12-09 (sonnet): Added `site/vite.local.config.ts` (build watch + `vite preview` on :5173, `/api` proxy to :3000, headers from `.generated/csp.json`, SPA fallback, mkcert HTTPS through `OG_LOCAL_HTTPS_CERT/KEY`); `up.sh` starts it, takes `--https` (stops with instructions if `mkcert` is missing) and runs `seed.py --metrics`; `generate.py` sets `SITE_ORIGIN` to https when `OG_LOCAL_HTTPS=1`. `mail.sh`/`mail.py`, `seed.py --metrics` (synthetic, deterministic, 7 days per minute, ~94k points), `smoke.sh`/`smoke.py` (28 checks incl. admin TOTP sign-in, refresh, /api/me, profile, admin 200/403, submit + approve + researcher permission + captured email, usage counters, Lambda metrics, flag off -> 404), `local-infra/README.md`, root README line, Python tests for the metrics.
  Deviation: the site is not the Vite dev server (see Follow-ups): same headers, rebuilt on change, reload to see it. `--https` itself was not run (no `mkcert` here); only its missing-mkcert path is by design.
  Verified: `local-infra/reset.sh` + `up.sh`, `curl -I http://localhost:5173/` shows the CSP and security headers; `local-infra/smoke.sh` -> 28 of 28 passed; `mail.sh` listed and showed the approval email; `local-infra/down.sh`. `tools/ci.sh` -> CI OK (76 Python tests).
