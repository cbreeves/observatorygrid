#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Creates (or updates) tools/.venv with the packages in tools/python-requirements.txt.
#   tools/bootstrap-venv.sh [--recreate]
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# Resolve symlinks: in a ticket worktree tools/.venv links to the main tree's venv, and pip writes
# the path it was run with into every console script, which must not be the (temporary) worktree.
VENV="$(realpath -m "$ROOT/tools/.venv")"
REQ="$ROOT/tools/python-requirements.txt"
if [ "${1:-}" = "--recreate" ]; then rm -rf "$VENV"; fi
if [ ! -x "$VENV/bin/python" ]; then python3 -m venv "$VENV"; fi
# The stamp lets repeated runs skip pip (and the network) when nothing changed.
if ! cmp -s "$REQ" "$VENV/requirements.stamp"; then
  rm -f "$VENV/requirements.stamp"
  "$VENV/bin/python" -I -m pip install --quiet --disable-pip-version-check -r "$REQ"
  cp "$REQ" "$VENV/requirements.stamp"
fi
"$VENV/bin/cfn-lint" --version
"$VENV/bin/checkov" --version
"$VENV/bin/bandit" --version | head -n 1
"$VENV/bin/pip-licenses" --version
echo "venv ready: $VENV"
