#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Container smoke test of the analysis image (T-079): builds analysis/Dockerfile (Docker's layer
# cache makes repeat builds take seconds; the first one downloads several hundred MB and takes minutes),
# then runs analysis/test/smoke.py: an offline ASTAP solve of a synthetic frame, and headless XISF,
# DSLR raw (DNG) and AVI conversions checked pixel by pixel. Never pushes the image, never uses AWS.
#   analysis/test/smoke.sh [smoke.py options, e.g. --keep or --only solve]
# Exits 0 with a "skipped" line when Docker isn't available (tools/check.sh --area analysis).
# WITH_D50=1 builds the image with ASTAP's D50 star database (Dockerfile; Gaia license question, T-079).
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
IMAGE="observatorygrid-analysis:local"
if ! command -v docker >/dev/null 2>&1 || ! docker info >/dev/null 2>&1; then
  echo "analysis smoke: skipped (Docker is not installed or its daemon is not reachable)"
  exit 0
fi
"$ROOT/analysis/bootstrap.sh" >/dev/null
start=$SECONDS
docker build --quiet --platform linux/amd64 --build-arg "WITH_D50=${WITH_D50:-0}" -t "$IMAGE" "$ROOT/analysis" >/dev/null
echo "image $IMAGE built or up to date ($((SECONDS - start)) s)"
exec "$ROOT/analysis/.venv/bin/python" -I -B "$ROOT/analysis/test/smoke.py" --image "$IMAGE" "$@"
