#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Fast check for the edit-test loop. tools/ci.sh is still the gate before a ticket is done.
#
# Usage: tools/check.sh [--all] [--area AREA]...
#   (no option)   check only the areas whose files changed against HEAD (tracked or untracked):
#                   api/            typecheck + node tests (no bundle)
#                   site/           typecheck (tsc -b; no vite build) + vitest + stylelint
#                   shared/         both api and site (each imports it; its tests run with the api's)
#                   infrastructure/ cfn-lint on the changed templates; deploy.py byte-compiled;
#                                   Checkov (iac-security)
#                   tools/, tests/python/, local-infra/*.py  Python tests; Bandit (python-security)
#                   analysis/       its unit tests (analysis/.venv), Bandit, and the container smoke test
#                                   (analysis/test/smoke.sh: builds the image; skipped without Docker)
#                 plus: the secrets scan, always; the license check when a package-lock.json, a
#                 requirements file or the license lists changed (area `licenses`)
#   --area AREA   check AREA (api, site, infrastructure, tools, analysis, licenses) whether or not it changed
#   --all         every area
# Dependencies are installed (npm ci, tools/.venv) only when missing or out of date.
# Output is short; the full output is in build/check.log.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
source tools/env.sh

declare -A want=()
ALL=0
while [ $# -gt 0 ]; do
  case "$1" in
    --all) ALL=1; shift ;;
    --area) want[$2]=1; shift 2 ;;
    -h | --help) sed -n '3,21p' "$0"; exit 0 ;;
    *) echo "unknown option: $1 (see --help)" >&2; exit 2 ;;
  esac
done

mkdir -p build
LOG="build/check.log"
: >"$LOG"
OUT="$(mktemp)"
trap 'rm -f "$OUT"' EXIT

# run NAME COMMAND...: run one step quietly; print one line, or the errors on failure.
run() {
  local name="$1" start=$SECONDS rc=0
  shift
  "$@" >"$OUT" 2>&1 || rc=$?
  { echo "== $name: $* =="; cat "$OUT"; } >>"$LOG"
  if [ "$rc" -ne 0 ]; then
    echo "FAILED  $name (exit $rc)"
    echo "-- errors --"
    grep -E -i 'error[: ]|error TS|FAILED|not ok|Traceback|exception|^[EW][0-9]{4} ' "$OUT" | head -n 40 || true
    echo "-- last lines --"
    tail -n 40 "$OUT"
    echo "Full output: $LOG"
    exit "$rc"
  fi
  printf 'ok      %-24s %4d s  %s\n' "$name" $((SECONDS - start)) \
    "$(grep -E '^# (pass|fail) [0-9]+$|^Ran [0-9]+ tests|^(secrets|licenses|python-security): |^Passed checks|^analysis smoke: skipped|^skipped solve' "$OUT" |
       sed 's/^# //' | paste -sd ' ')"
}

deps() {
  if ! command -v npm >/dev/null 2>&1; then
    echo "npm not found: Node.js $OG_NODE_MAJOR_MIN+ is required (see tools/ci.sh prerequisites)"
    return 1
  fi
  if ! cmp -s "$1/package-lock.json" "$1/node_modules/.og-lock.stamp"; then
    npm ci --prefix "$1" --no-audit --no-fund
    cp "$1/package-lock.json" "$1/node_modules/.og-lock.stamp"
  fi
}

changed=$( { git diff --name-only HEAD; git ls-files --others --exclude-standard; } | sort -u)
if [ "$ALL" = 1 ]; then
  want=([api]=1 [site]=1 [infrastructure]=1 [tools]=1 [analysis]=1 [licenses]=1)
elif [ "${#want[@]}" = 0 ]; then
  while IFS= read -r f; do
    case "$f" in
      api/*) want[api]=1 ;;
      site/*) want[site]=1 ;;
      shared/*) want[api]=1; want[site]=1 ;;
      infrastructure/*) want[infrastructure]=1 ;;
      tools/* | tests/python/* | local-infra/*.py) want[tools]=1 ;;
      analysis/*) want[analysis]=1 ;;
    esac
    case "$f" in
      *package-lock.json | *requirements.txt | tools/allowed-licenses.json | tools/license-exceptions.json \
        | tools/check_licenses.py) want[licenses]=1 ;;
    esac
  done <<<"$changed"
fi
run secrets tools/scan-secrets.sh  # always: it takes a second or two
if [ "${#want[@]}" = 0 ]; then
  echo "no checked area changed; only the secrets scan run (use --area AREA or --all)"
  exit 0
fi

# shared/ has its own dependencies (astronomy-engine), resolved from shared/node_modules by both packages.
if [ -n "${want[api]:-}" ] || [ -n "${want[site]:-}" ]; then
  run "shared deps" deps shared
fi
if [ -n "${want[api]:-}" ]; then
  run "api deps" deps api
  run "api typecheck" npm --prefix api run --silent typecheck
  run "api tests" npm --prefix api test --silent
fi
if [ -n "${want[site]:-}" ]; then
  run "site deps" deps site
  run "site typecheck" npm --prefix site exec --silent -- tsc -b site
  run "site tests" npm --prefix site test --silent
  run "site lint" npm --prefix site run --silent lint:css
fi
if [ -n "${want[infrastructure]:-}" ] || [ -n "${want[tools]:-}" ] || [ -n "${want[licenses]:-}" ]; then
  run "python venv" tools/bootstrap-venv.sh
fi
if [ -n "${want[infrastructure]:-}" ]; then
  mapfile -t yaml < <(printf '%s\n' "$changed" | grep -E '^infrastructure/[^/]+\.yaml$' |
                      while IFS= read -r f; do [ -f "$f" ] && echo "$f"; done || true)
  [ "$ALL" = 1 ] || [ "${#yaml[@]}" = 0 ] && yaml=(infrastructure/*.yaml)
  run cfn-lint cfn-lint --ignore-checks W3002 -- "${yaml[@]}"
  run "deploy.py compiles" python3 -I -m py_compile infrastructure/deploy.py
  run iac-security tools/security-checks.sh iac
fi
if [ -n "${want[tools]:-}" ]; then
  run "python tests" tools/.venv/bin/python -I -B -m unittest discover --buffer -s tests/python -t tests/python
  run python-security tools/security-checks.sh python
fi
if [ -n "${want[analysis]:-}" ]; then
  run "analysis venv" analysis/bootstrap.sh
  run "analysis tests" analysis/.venv/bin/python -I -B -m unittest discover --buffer -s analysis/test -t analysis/test
  [ -n "${want[tools]:-}" ] || run python-security tools/security-checks.sh python
  run "analysis smoke" analysis/test/smoke.sh
fi
if [ -n "${want[licenses]:-}" ]; then
  for d in api site; do run "$d deps" deps "$d"; done
  run "local-infra venv" local-infra/bootstrap.sh
  run "analysis venv" analysis/bootstrap.sh
  run licenses tools/security-checks.sh licenses
fi
echo "check OK (not the gate: run tools/ci.sh before marking the ticket done)"
