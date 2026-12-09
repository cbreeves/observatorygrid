#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Installs the pinned Gitleaks release (MIT) into tools/bin/ (gitignored) for tools/ci.sh's `secrets`
# step, after checking the download's SHA-256 against the value below. Needs network on first run;
# no sudo. Checkov, Bandit and pip-licenses come from tools/bootstrap-venv.sh, and the npm license
# checker through npx at the version pinned in tools/check_licenses.py.
#   tools/bootstrap-security.sh [--force]
# To upgrade: change VERSION and SHA256 together, taking SHA256 from the release's checksums.txt,
# and check the license at the new tag.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BIN="$ROOT/tools/bin"
VERSION=8.30.1
SHA256=551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb  # gitleaks_8.30.1_linux_x64.tar.gz
ASSET="gitleaks_${VERSION}_linux_x64.tar.gz"
URL="https://github.com/gitleaks/gitleaks/releases/download/v${VERSION}/${ASSET}"

case "$(uname -s)-$(uname -m)" in
  Linux-x86_64) ;;
  *) echo "error: only linux-x64 is pinned here (this is $(uname -s)-$(uname -m))" >&2; exit 1 ;;
esac
if [ "${1:-}" != "--force" ] && [ -x "$BIN/gitleaks" ] && [ "$("$BIN/gitleaks" version 2>/dev/null)" = "$VERSION" ]; then
  echo "gitleaks $VERSION already in $BIN"
  exit 0
fi

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
echo "downloading $URL"
curl --fail --silent --show-error --location --proto '=https' --tlsv1.2 -o "$TMP/$ASSET" "$URL"
echo "$SHA256  $TMP/$ASSET" | sha256sum --check --status || {
  echo "error: SHA-256 of $ASSET does not match the pinned value; not installing" >&2
  exit 1
}
mkdir -p "$TMP/x" "$BIN"
tar -xzf "$TMP/$ASSET" -C "$TMP/x" gitleaks LICENSE
install -m 0755 "$TMP/x/gitleaks" "$BIN/gitleaks"
install -m 0644 "$TMP/x/LICENSE" "$BIN/gitleaks.LICENSE"
echo "installed gitleaks $("$BIN/gitleaks" version) to $BIN (SHA-256 verified)"
