#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Installs the pinned Gitleaks release (MIT) into tools/bin/ (gitignored) for tools/ci.sh's `secrets`
# step, and the pinned OSV-Scanner release (Apache-2.0, checked at the v2.7.1 tag) for tools/security.sh
# (T-054), after checking each download's SHA-256 against the values below. Needs network on first run;
# no sudo. Checkov, Bandit and pip-licenses come from tools/bootstrap-venv.sh, and the npm license
# checker through npx at the version pinned in tools/check_licenses.py.
#   tools/bootstrap-security.sh [--force]
# To upgrade: change VERSION and SHA256 (OSV_VERSION and OSV_SHA256 for OSV-Scanner) together, taking
# the SHA256 from the release's checksums file, and check the license at the new tag.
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
OSV_VERSION=2.7.1
OSV_SHA256=fb7dab19a8bd9bbe5c3189f09d4b7ee1820c9553a23bac202648a56efd2f6ee8  # osv-scanner_linux_amd64 in osv-scanner_SHA256SUMS
OSV_URL="https://github.com/google/osv-scanner/releases/download/v${OSV_VERSION}/osv-scanner_linux_amd64"
OSV_LICENSE_URL="https://raw.githubusercontent.com/google/osv-scanner/v${OSV_VERSION}/LICENSE"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
FORCE="${1:-}"

install_osv() {
  if [ "$FORCE" != "--force" ] && [ -x "$BIN/osv-scanner" ] \
     && "$BIN/osv-scanner" --version 2>/dev/null | head -n 1 | grep -q "version: $OSV_VERSION$"; then
    echo "osv-scanner $OSV_VERSION already in $BIN"
    return 0
  fi
  echo "downloading $OSV_URL"
  curl --fail --silent --show-error --location --proto '=https' --tlsv1.2 -o "$TMP/osv-scanner" "$OSV_URL"
  echo "${OSV_SHA256%% *}  $TMP/osv-scanner" | sha256sum --check --status || {
    echo "error: SHA-256 of osv-scanner does not match the pinned value; not installing" >&2
    return 1
  }
  curl --fail --silent --show-error --location --proto '=https' --tlsv1.2 -o "$TMP/osv.LICENSE" "$OSV_LICENSE_URL"
  mkdir -p "$BIN"
  install -m 0755 "$TMP/osv-scanner" "$BIN/osv-scanner"
  install -m 0644 "$TMP/osv.LICENSE" "$BIN/osv-scanner.LICENSE"
  echo "installed osv-scanner $OSV_VERSION to $BIN (SHA-256 verified)"
}

if [ "$FORCE" != "--force" ] && [ -x "$BIN/gitleaks" ] && [ "$("$BIN/gitleaks" version 2>/dev/null)" = "$VERSION" ]; then
  echo "gitleaks $VERSION already in $BIN"
  install_osv
  exit 0
fi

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
install_osv
