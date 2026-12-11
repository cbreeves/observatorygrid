#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Single CI gate: prerequisites, dependencies, API typecheck/tests/bundle, site build, the bundles' third-party
# notices (tools/check_notices.py, T-123), site CSS lint,
# CloudFormation lint, the Python tests of the repo's tooling and of analysis/, and the blocking security and license
# checks: secrets (Gitleaks), iac-security (Checkov), python-security (Bandit), licenses. It ends with one
# informational line about the last tools/security.sh vulnerability report (T-054), which never affects it.
# Usage: tools/ci.sh
#
# Output is short: one line per step. Each step's full output goes to build/ci.log; a failing step
# prints its errors and its last lines, plus the log's path. CI_VERBOSE=1 prints everything as well
# (the ticket runner uses it for its saved CI logs). While iterating on a change, use
# tools/check.sh, which only checks the areas you changed; run this once at the end.
# The analysis image's container smoke test (analysis/test/smoke.sh) is not part of this gate: its first
# build downloads about 1.3 GB including the D50 star database; run it with tools/check.sh --area analysis (T-079).
# Nothing here talks to AWS.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
source tools/env.sh

mkdir -p build
LOG="build/ci.log"
: >"$LOG"
STEP_OUT="$(mktemp)"
trap 'rm -f "$STEP_OUT"' EXIT

# step NAME COMMAND...: run a step, append its output to $LOG, and print one line about it.
step() {
  local name="$1" start=$SECONDS rc=0
  shift
  echo "== $name ==" >>"$LOG"
  if [ "${CI_VERBOSE:-0}" = 1 ]; then
    echo "== $name =="
    "$@" 2>&1 | tee "$STEP_OUT" || rc=${PIPESTATUS[0]}
  else
    "$@" >"$STEP_OUT" 2>&1 || rc=$?
  fi
  cat "$STEP_OUT" >>"$LOG"
  if [ "$rc" -ne 0 ]; then
    echo "FAILED  $name (exit $rc, $((SECONDS - start)) s)"
    if [ "${CI_VERBOSE:-0}" != 1 ]; then
      echo "-- errors --"
      grep -E -i 'error[: ]|error TS|FAILED|not ok|Traceback|exception|^[EW][0-9]{4} ' "$STEP_OUT" | head -n 40 || true
      echo "-- last lines --"
      tail -n 40 "$STEP_OUT"
    fi
    echo "Full output: $LOG"
    exit "$rc"
  fi
  printf 'ok      %-24s %4d s  %s\n' "$name" $((SECONDS - start)) "$(summary "$name")"
}

# A short result for steps that have one.
summary() {
  case "$1" in
    "api tests") sed -n -E 's/^# (pass|fail|skipped|todo) ([0-9]+)$/\1 \2/p' "$STEP_OUT" | paste -sd ' ' ;;
    "python tests" | "analysis tests") grep -E '^Ran [0-9]+ tests' "$STEP_OUT" | tail -n 1 ;;
    secrets | python-security | licenses | notices) tail -n 1 "$STEP_OUT" ;;
    iac-security) grep -E '^Passed checks' "$STEP_OUT" | paste -sd ' ' ;;
    prerequisites) head -n 1 "$STEP_OUT" ;;
  esac
}

prerequisites() {
  local missing=0 major
  if ! command -v node >/dev/null 2>&1 || ! command -v npm >/dev/null 2>&1; then
    echo "error: Node.js $OG_NODE_MAJOR_MIN or newer (with npm) is not installed or not on PATH"
    missing=1
  else
    major=$(node -p 'process.versions.node.split(".")[0]')
    if [ "$major" -lt "$OG_NODE_MAJOR_MIN" ]; then
      echo "error: Node.js $(node --version) is too old; need $OG_NODE_MAJOR_MIN or newer"
      missing=1
    fi
  fi
  if ! python3 -c 'import venv, ensurepip' 2>/dev/null; then
    echo "error: python3 venv support is missing (package python3-venv)"
    missing=1
  fi
  if [ ! -x tools/bin/gitleaks ]; then
    echo "error: gitleaks is not installed in tools/bin: run tools/bootstrap-security.sh"
    missing=1
  fi
  [ "$missing" = 0 ] && echo "node $(node --version), npm $(npm --version), $(python3 --version)"
  return "$missing"
}

# deps DIR: npm ci in DIR when its lockfile changed since the last install here.
deps() {
  if cmp -s "$1/package-lock.json" "$1/node_modules/.og-lock.stamp"; then
    echo "up to date"
    return 0
  fi
  npm ci --prefix "$1" --no-audit --no-fund
  cp "$1/package-lock.json" "$1/node_modules/.og-lock.stamp"
}

# The same cfn-lint call as `infrastructure/deploy.py lint` (which needs the AWS CLI to start).
# W3002: api.yaml's local CodeUri paths are expected; the api deploy step packages them.
cfn_lint() {
  cfn-lint --ignore-checks W3002 -- infrastructure/*.yaml
}

step prerequisites prerequisites
step secrets tools/scan-secrets.sh
step "python venv" tools/bootstrap-venv.sh
step "shared deps" deps shared
step "api deps" deps api
step "api typecheck" npm --prefix api run --silent typecheck
step "api tests" npm --prefix api test --silent
step "api bundle" npm --prefix api run --silent build
step "site deps" deps site
step "site build" npm --prefix site run --silent build
# Every package bundled into api/dist/* and site/dist has its licence text in the shipped notices (T-123).
step notices tools/.venv/bin/python -I -B tools/check_notices.py
step "site tests" npm --prefix site test --silent
step "site lint" npm --prefix site run --silent lint:css
step "cfn-lint" cfn_lint
step "python tests" tools/.venv/bin/python -I -B -m unittest discover --buffer -s tests/python -t tests/python
step "analysis venv" analysis/bootstrap.sh
step "analysis tests" analysis/.venv/bin/python -I -B -m unittest discover --buffer -s analysis/test -t analysis/test
step iac-security tools/security-checks.sh iac
step python-security tools/security-checks.sh python
step "local-infra venv" local-infra/bootstrap.sh
step licenses tools/security-checks.sh licenses
echo "CI OK"
# Informational only: the last on-demand report of tools/security.sh. Never runs the scan, never fails.
tools/.venv/bin/python -I -B tools/osv_report.py last || true
