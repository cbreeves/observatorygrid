#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# On-demand dependency vulnerability report (T-054). NOT part of tools/ci.sh and never blocking: a new
# advisory must not fail unrelated tickets. Runs OSV-Scanner (tools/bootstrap-security.sh installs the
# pinned release) over every package-lock.json and requirements*.txt in the repo, prints a table, and writes
#   build/security/osv.json      the full scanner output
#   build/security/summary.txt   "<UTC timestamp> <one-line summary>", which tools/ci.sh shows
# Exit status: 0 when the scan ran, even with findings; non-zero only when the scan itself failed (tool
# missing, no network). Only package names and versions are sent to osv.dev. A finding that needs fixing
# becomes a ticket; allow-listed advisories live in osv-scanner.toml, each with a reason and a review date.
#   tools/security.sh
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
source tools/env.sh

OSV="tools/bin/osv-scanner"
OUT="build/security"
if [ ! -x "$OSV" ]; then
  echo "error: osv-scanner is not installed: run tools/bootstrap-security.sh" >&2
  exit 1
fi

mapfile -t files < <(git ls-files --cached --others --exclude-standard -- \
  '*package-lock.json' '*requirements*.txt' | while IFS= read -r f; do [ -f "$f" ] && echo "$f"; done)
if [ "${#files[@]}" -eq 0 ]; then
  echo "error: no lockfiles or requirements files found" >&2
  exit 1
fi
args=()
for f in "${files[@]}"; do args+=(-L "$f"); done
[ -f osv-scanner.toml ] && args+=(--config osv-scanner.toml)

mkdir -p "$OUT"
rm -f "$OUT/osv.json.tmp"
rc=0
# Exit 0 = no findings, 1 = findings; anything else (or no output file) = the scan failed.
"$OSV" scan source "${args[@]}" --format json --output-file "$OUT/osv.json.tmp" \
  >"$OUT/osv.log" 2>&1 || rc=$?
if { [ "$rc" -ne 0 ] && [ "$rc" -ne 1 ]; } || [ ! -s "$OUT/osv.json.tmp" ]; then
  tail -n 20 "$OUT/osv.log" >&2
  echo "error: the vulnerability scan failed (osv-scanner exit $rc); see $OUT/osv.log" >&2
  rm -f "$OUT/osv.json.tmp"
  exit 1
fi
mv "$OUT/osv.json.tmp" "$OUT/osv.json"

PY=python3
[ -x tools/.venv/bin/python ] && PY=tools/.venv/bin/python
"$PY" -I -B tools/osv_report.py table "$OUT/osv.json"
echo "$(date -u +%Y-%m-%dT%H:%MZ) $("$PY" -I -B tools/osv_report.py summary "$OUT/osv.json")" >"$OUT/summary.txt"
echo
echo "scanned ${#files[@]} files: ${files[*]}"
echo "$(cat "$OUT/summary.txt")  (full report: $OUT/osv.json)"
