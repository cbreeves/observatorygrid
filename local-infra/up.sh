#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Starts the local stack (docs/design/local-infra.md §6): emulators (docker compose), the generated SAM
# template, the API bundle (esbuild, watching for changes) and `sam local start-api` on :3000.
# Stays in the foreground; Ctrl-C stops SAM and the watcher (down.sh stops the emulators).
# It can never reach AWS: lib.sh sources env.sh and runs guard.py first.
#   local-infra/up.sh [--no-sam]    (--no-sam: stop after the emulators and the generated files)
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
ROOT="$OG_ROOT"
GEN="$LI_DIR/.generated"
NO_SAM=0
[ "${1:-}" = "--no-sam" ] && NO_SAM=1

command -v docker >/dev/null || { echo "docker is not installed" >&2; exit 1; }
docker info >/dev/null 2>&1 || { echo "docker is not usable by this user (see docs/design/local-infra.md §8)" >&2; exit 1; }
[ -x "$LI_DIR/.venv/bin/sam" ] || "$LI_DIR/bootstrap.sh"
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
python3 "$LI_DIR/guard.py" --env-json "$GEN/env.json" || exit 1

echo "NOTE: the stack is unseeded (seeding is T-033): the tables, user pool and keys do not exist yet,"
echo "      so API calls that need them fail until then."
[ "$NO_SAM" = 1 ] && { echo "emulators are up (--no-sam)."; exit 0; }

# The bundle is built in watch mode; SAM runs each invocation in a fresh container, so the next
# request uses the new code.
(cd "$ROOT/api" && exec node build.mjs --watch) &
WATCH_PID=$!
echo $$ >"$GEN/up.pid"
trap 'kill $WATCH_PID 2>/dev/null || true; rm -f "$GEN/up.pid"' EXIT
for _ in $(seq 1 60); do
  [ -f "$ROOT/api/dist/usage-read/index.mjs" ] && break
  sleep 1
done

"$LI_DIR/.venv/bin/sam" local start-api \
  --template "$GEN/template.yaml" \
  --env-vars "$GEN/env.json" \
  --docker-network og-local \
  --host 127.0.0.1 --port 3000 \
  --region us-east-1
