# SPDX-License-Identifier: Apache-2.0
# Sourced by every local-infra script: local environment, then the guard. Nothing may call an AWS SDK
# or CLI before this has passed.
LI_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=../tools/env.sh
source "$LI_DIR/../tools/env.sh"
# shellcheck source=env.sh
source "$LI_DIR/env.sh"
python3 "$LI_DIR/guard.py" || exit 1

COMPOSE_FILE="$LI_DIR/compose.yaml"
# The distro's docker-compose 1.29 (no `docker compose` plugin) is supported too.
if docker compose version >/dev/null 2>&1; then
  compose() { docker compose -p og-local -f "$COMPOSE_FILE" "$@"; }
elif command -v docker-compose >/dev/null 2>&1; then
  compose() { docker-compose -p og-local -f "$COMPOSE_FILE" "$@"; }
else
  echo "docker compose is not installed" >&2; exit 1
fi
