#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# The blocking security and license checks, shared by tools/ci.sh and tools/check.sh (T-053).
#   tools/security-checks.sh iac        Checkov on the CloudFormation templates (.checkov.yaml)
#   tools/security-checks.sh python     Bandit, medium severity and confidence or higher, on the Python
#                                       tooling: tools/, local-infra/, infrastructure/deploy.py, analysis/
#   tools/security-checks.sh licenses   tools/check_licenses.py: every npm and Python dependency
#                                       against tools/allowed-licenses.json
# The secrets scan is tools/scan-secrets.sh. Needs tools/.venv (tools/bootstrap-venv.sh); `licenses`
# also needs node_modules, local-infra/.venv, analysis/.venv and npx (it fetches the pinned npm checker once).
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
VENV=tools/.venv/bin

case "${1:-}" in
  iac)
    # Templates: infrastructure/*.yaml and any committed under local-infra/ (its SAM template is
    # generated from api.yaml into the gitignored .generated/, so it is covered by api.yaml).
    # One run per directory: given several --directory options, Checkov reports the first one twice.
    for dir in infrastructure local-infra; do
      echo "== $dir"
      "$VENV/checkov" --config-file .checkov.yaml --directory "$dir" \
        --skip-path '/\.venv/' --skip-path '/\.generated/' --skip-path '/node_modules/'
    done
    ;;
  python)
    mapfile -t files < <(git ls-files --cached --others --exclude-standard -- \
      'tools/*.py' 'local-infra/*.py' infrastructure/deploy.py 'analysis/*.py' | while IFS= read -r f; do [ -f "$f" ] && echo "$f"; done)
    rc=0
    out=$("$VENV/bandit" --quiet --severity-level medium --confidence-level medium -- "${files[@]}" 2>&1) || rc=$?
    # The reasons after `# nosec <ID>:` make Bandit warn that they are not test ids; drop those lines.
    printf '%s\n' "$out" | grep -v 'WARNING	Test in comment:' || true
    if [ "$rc" -ne 0 ]; then
      echo "error: bandit found issues (above): fix them, or mark them # nosec <ID>: <reason>"
      exit "$rc"
    fi
    echo "python-security: ${#files[@]} files clean"
    ;;
  licenses)
    "$VENV/python" -I -B tools/check_licenses.py
    ;;
  *)
    sed -n '3,10p' "$0"
    exit 2
    ;;
esac
