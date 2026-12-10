#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Creates (or updates) analysis/.venv with analysis/requirements.txt, for the analysis tests and the
# container smoke test. Its own venv, not tools/.venv: astropy 8 needs packaging>=25 and Checkov
# (tools/.venv) needs packaging<24 (T-079). Needs network on first run. No sudo.
#   analysis/bootstrap.sh [--recreate]
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
VENV="$(realpath -m "$HERE/.venv")"  # resolve a worktree symlink (see tools/bootstrap-venv.sh)
REQ="$HERE/requirements.txt"
if [ "${1:-}" = "--recreate" ]; then rm -rf "$VENV"; fi
if [ ! -x "$VENV/bin/python" ]; then python3 -m venv "$VENV"; fi
# The stamp lets repeated runs skip pip (and the network) when nothing changed.
if ! cmp -s "$REQ" "$VENV/requirements.stamp"; then
  rm -f "$VENV/requirements.stamp"
  "$VENV/bin/python" -I -m pip install --quiet --disable-pip-version-check -r "$REQ"
  cp "$REQ" "$VENV/requirements.stamp"
fi
"$VENV/bin/python" -I -c 'import astropy, numpy; print(f"astropy {astropy.__version__}, numpy {numpy.__version__}")'
echo "venv ready: $VENV"
