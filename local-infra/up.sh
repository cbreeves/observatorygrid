#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Starts the local stack (docs/design/local-infra.md §6): emulators (docker compose), the generated SAM
# template, the API bundle (esbuild, watching for changes) and `sam local start-api` on :3000.
# Stays in the foreground; Ctrl-C stops SAM and the watcher (down.sh stops the emulators).
# It can never reach AWS: lib.sh sources env.sh and runs guard.py first.
#   local-infra/up.sh [--no-sam] [--flags off] [--https]
#     --no-sam     stop after the emulators are up and seeded
#     --flags off  seed no feature-flag states (every flag off); default: every flag on for everyone
#     --https      serve the site on https://localhost:5173 with an mkcert certificate (needs mkcert)
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
ROOT="$OG_ROOT"
GEN="$LI_DIR/.generated"
NO_SAM=0
HTTPS=0
SITE_URL=http://localhost:5173
SEED_ARGS=()
while [ $# -gt 0 ]; do
  case "$1" in
    --no-sam) NO_SAM=1 ;;
    --https) HTTPS=1 ;;
    --flags) SEED_ARGS+=(--flags "${2:?--flags needs on or off}"); shift ;;
    *) echo "usage: local-infra/up.sh [--no-sam] [--flags on|off] [--https]" >&2; exit 2 ;;
  esac
  shift
done

if [ "$HTTPS" = 1 ] && ! command -v mkcert >/dev/null; then
  echo "--https needs mkcert (https://github.com/FiloSottile/mkcert), which is not installed." >&2
  echo "Install it (no sudo needed: download the binary and put it on PATH), run 'mkcert -install' once, then retry." >&2
  echo "Without --https use Chrome or Firefox: they accept the __Host- cookie on http://localhost." >&2
  exit 1
fi
[ "$HTTPS" = 1 ] && { export OG_LOCAL_HTTPS=1; SITE_URL=https://localhost:5173; }  # generate.py: SITE_ORIGIN
command -v docker >/dev/null || { echo "docker is not installed" >&2; exit 1; }
docker info >/dev/null 2>&1 || { echo "docker is not usable by this user (see docs/design/local-infra.md §8)" >&2; exit 1; }
[ -x "$LI_DIR/.venv/bin/sam" ] || "$LI_DIR/bootstrap.sh"
[ -d "$ROOT/site/node_modules" ] || npm --prefix "$ROOT/site" ci --no-audit --no-fund
[ -d "$ROOT/api/node_modules" ] || npm --prefix "$ROOT/api" ci --no-audit --no-fund

# docker-compose 1.29 cannot recreate containers, so always start from nothing (Moto's state is lost
# on stop anyway).
compose down --remove-orphans >/dev/null 2>&1 || true
compose up -d
echo "waiting for the emulators..."
for _ in $(seq 1 60); do
  unhealthy=0
  for id in $(compose ps -q); do
    [ "$(docker inspect -f '{{.State.Health.Status}}' "$id")" = healthy ] || unhealthy=1
  done
  [ "$unhealthy" = 0 ] && break
  sleep 2
done
[ "$unhealthy" = 0 ] || { echo "the emulators did not become healthy" >&2; compose ps >&2; exit 1; }

mkdir -p "$GEN"
"$ROOT/tools/.venv/bin/python" "$LI_DIR/generate.py"
# The emulators were just started from nothing, so the stack is empty and this seeds it (seed.py is
# idempotent: on a stack that has its data it creates nothing). It also writes the emulators' ids into
# env.json and prints the users and their password.
"$LI_DIR/.venv/bin/python" "$LI_DIR/seed.py" ${SEED_ARGS[@]+"${SEED_ARGS[@]}"}
# Synthetic Lambda metrics for the Usage tab (7 days; idempotent).
"$LI_DIR/.venv/bin/python" "$LI_DIR/seed.py" --metrics
python3 "$LI_DIR/guard.py" --env-json "$GEN/env.json" || exit 1
[ "$NO_SAM" = 1 ] && { echo "emulators are up and seeded (--no-sam)."; exit 0; }

# The bundle is built in watch mode; SAM runs each invocation in a fresh container, so the next
# request uses the new code.
(cd "$ROOT/api" && exec node build.mjs --watch) &
WATCH_PID=$!
echo $$ >"$GEN/up.pid"

# The site: built in watch mode and served by `vite preview` on :5173 with the production security
# headers (site/vite.local.config.ts). Reload the page after an edit.
if [ "$HTTPS" = 1 ]; then
  mkdir -p "$GEN/tls"
  (cd "$GEN/tls" && mkcert -cert-file cert.pem -key-file key.pem localhost 127.0.0.1 ::1 >/dev/null)
  export OG_LOCAL_HTTPS_CERT="$GEN/tls/cert.pem" OG_LOCAL_HTTPS_KEY="$GEN/tls/key.pem"
fi
(cd "$ROOT/site" && exec node_modules/.bin/vite build --config vite.local.config.ts --watch) >"$GEN/site-build.log" 2>&1 &
BUILD_PID=$!
for _ in $(seq 1 90); do
  [ -f "$ROOT/build/local-site/index.html" ] && break
  sleep 1
done
[ -f "$ROOT/build/local-site/index.html" ] || { echo "the site did not build; see $GEN/site-build.log" >&2; exit 1; }
(cd "$ROOT/site" && exec node_modules/.bin/vite preview --config vite.local.config.ts) >"$GEN/site-serve.log" 2>&1 &
SITE_PID=$!
trap 'kill $WATCH_PID $BUILD_PID $SITE_PID 2>/dev/null || true; rm -f "$GEN/up.pid"' EXIT
echo "site: $SITE_URL"
for _ in $(seq 1 60); do
  [ -f "$ROOT/api/dist/usage-read/index.mjs" ] && break
  sleep 1
done

# sam_local.py is `sam` with HTTP API request headers lower-cased, as API Gateway sends them.
"$LI_DIR/.venv/bin/python" "$LI_DIR/sam_local.py" local start-api \
  --template "$GEN/template.yaml" \
  --env-vars "$GEN/env.json" \
  --docker-network og-local \
  --host 127.0.0.1 --port 3000 \
  --region us-east-1
