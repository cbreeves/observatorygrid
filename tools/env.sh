# SPDX-License-Identifier: Apache-2.0
# Source this file: `source tools/env.sh`. Idempotent; never fails, so tools/ci.sh can report what
# is missing in its own "prerequisites" step.
#   - Node.js: `node` on PATH, else the newest one under nvm, fnm, or volta.
#   - tools/.venv/bin (cfn-lint, Checkov, Bandit, pip-licenses: tools/bootstrap-venv.sh) and tools/bin
#     (Gitleaks: tools/bootstrap-security.sh) go first on PATH.
OG_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
export OG_ROOT
export OG_NODE_MAJOR_MIN=24   # api/build.mjs targets node24; api tests use --experimental-strip-types
_og_prepend() {
    local cur="${!1:-}"
    case ":$cur:" in *":$2:"*) ;; *) export "$1=$2${cur:+:$cur}" ;; esac
}
if ! command -v node >/dev/null 2>&1; then
    for _og_dir in \
        $(ls -d "$HOME"/.nvm/versions/node/*/bin 2>/dev/null | sort -V | tail -n 1) \
        $(ls -d "$HOME"/.local/share/fnm/node-versions/*/installation/bin 2>/dev/null | sort -V | tail -n 1) \
        "$HOME/.volta/bin"; do
        if [ -x "$_og_dir/node" ]; then _og_prepend PATH "$_og_dir"; break; fi
    done
    unset _og_dir
fi
_og_prepend PATH "$OG_ROOT/tools/.venv/bin"
_og_prepend PATH "$OG_ROOT/tools/bin"
unset -f _og_prepend
