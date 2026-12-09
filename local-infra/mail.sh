#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Lists the emails the local API "sent" (they are captured, never delivered), newest first;
# `mail.sh <n>` shows one. See mail.py.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
exec python3 "$LI_DIR/mail.py" "$@"
