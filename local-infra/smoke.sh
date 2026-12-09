#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# End-to-end checks of the running local stack (docs/design/local-infra.md §7); prints ok/FAILED per
# check and exits non-zero if any failed. Needs `local-infra/up.sh` running (on a freshly reset stack:
# the checks submit and approve an application, and briefly turn a feature flag off).
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
exec python3 "$LI_DIR/smoke.py" "$@"
