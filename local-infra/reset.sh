#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Resets the stack to a clean state: stop everything (emulator state is in memory, so this deletes all
# local data), then start again with up.sh (which seeds). Arguments go to up.sh.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
"$HERE/down.sh"
exec "$HERE/up.sh" "$@"
