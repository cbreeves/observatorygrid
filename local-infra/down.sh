#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Stops the local stack: the emulators (all their data is lost, design §2.2), `sam local start-api`
# and the esbuild watcher, if up.sh is running elsewhere.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
if [ -f "$LI_DIR/.generated/up.pid" ]; then
  pid="$(cat "$LI_DIR/.generated/up.pid")"
  pkill -P "$pid" 2>/dev/null || true   # sam and the esbuild watcher
  kill "$pid" 2>/dev/null || true
  rm -f "$LI_DIR/.generated/up.pid"
fi
# Lambda containers started by SAM sit on the og-local network and would block its removal.
for id in $(docker ps -q --filter network=og-local); do
  case " $(compose ps -q | tr '\n' ' ')" in *" $(docker inspect -f '{{.Id}}' "$id") "*) ;; *) docker rm -f "$id" >/dev/null 2>&1 || true ;; esac
done
compose down --remove-orphans
