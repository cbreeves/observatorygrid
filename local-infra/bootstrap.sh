#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Creates (or updates) local-infra/.venv with the packages in local-infra/requirements.txt (SAM CLI),
# and tools/.venv (cfn-lint, used by generate.py). Needs network on first run. No sudo.
#   local-infra/bootstrap.sh [--recreate]
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
VENV="$(realpath -m "$HERE/.venv")"  # resolve the worktree symlink (see tools/bootstrap-venv.sh)
REQ="$HERE/requirements.txt"
"$HERE/../tools/bootstrap-venv.sh" >/dev/null
if [ "${1:-}" = "--recreate" ]; then rm -rf "$VENV"; fi
if [ ! -x "$VENV/bin/python" ]; then python3 -m venv "$VENV"; fi
if ! cmp -s "$REQ" "$VENV/requirements.stamp"; then
  rm -f "$VENV/requirements.stamp"
  "$VENV/bin/python" -I -m pip install --quiet --disable-pip-version-check -r "$REQ"
  cp "$REQ" "$VENV/requirements.stamp"
fi
"$VENV/bin/sam" --version
echo "venv ready: $VENV"
