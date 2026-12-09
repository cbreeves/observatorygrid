#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Secrets scan of the working tree (tools/ci.sh and tools/check.sh `secrets` step): Gitleaks over every
# file git would commit (tracked, or untracked and not ignored), with .gitleaks.toml. Not the history;
# not gitignored output such as build/ or node_modules/. Findings are printed redacted.
#   tools/scan-secrets.sh
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
GITLEAKS="tools/bin/gitleaks"
if [ ! -x "$GITLEAKS" ]; then
  echo "error: gitleaks is not installed: run tools/bootstrap-security.sh"
  exit 1
fi
# Gitleaks' `dir` mode takes one directory, so give it a tree of links to exactly those files.
TREE="$(mktemp -d)"
trap 'rm -rf "$TREE"' EXIT
n=0
while IFS= read -r -d '' f; do
  [ -f "$f" ] || continue  # deleted but not yet staged
  mkdir -p "$TREE/$(dirname "$f")"
  ln -s "$PWD/$f" "$TREE/$f"
  n=$((n + 1))
done < <(git ls-files -z --cached --others --exclude-standard)
rc=0
"$GITLEAKS" dir "$TREE" --follow-symlinks --config .gitleaks.toml --no-banner --no-color --redact \
  --log-level warn --verbose 2>&1 | sed -e "s|$TREE/||g" -e "s|$PWD/||g" || rc=${PIPESTATUS[0]}
if [ "$rc" -ne 0 ]; then
  echo "error: gitleaks found secrets (values redacted above); see .gitleaks.toml for fake test values"
  exit "$rc"
fi
echo "secrets: $n files clean"
