#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# T-031 emulator compatibility spike: starts each candidate emulator in Docker
# (pinned images, ports bound to 127.0.0.1 only), runs every spike script
# against every candidate for its service, prints the matrix, and removes the
# containers. Never talks to AWS: credentials are dummies, the AWS config files
# are hidden, and lib.mjs refuses any request not addressed to localhost.
#
#   local-infra/spike/run.sh [service ...]   # default: all services
#
# Results: build/spike/results.jsonl, build/spike/matrix.md, emulator logs in build/spike/*.log.
set -euo pipefail

SPIKE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=../../tools/env.sh
source "$SPIKE_DIR/../../tools/env.sh"
OUT="$OG_ROOT/build/spike"
mkdir -p "$OUT"

# Pinned candidate images (tested versions; see docs/design/local-infra.md §2.1).
MOTO_IMAGE=motoserver/moto:5.2.7                 # Apache-2.0
COGNITO_LOCAL_IMAGE=jagregory/cognito-local:5.3.0 # MIT
LOCAL_KMS_IMAGE=nsmithuk/local-kms:3.11.7         # MIT
DYNAMODB_LOCAL_IMAGE=amazon/dynamodb-local:3.3.2  # Amazon DynamoDB Local License Agreement (dev-time only)

PREFIX=og-spike
MOTO_PORT=45000
COGNITO_LOCAL_PORT=45001
LOCAL_KMS_PORT=45002
DYNAMODB_LOCAL_PORT=45003
SHIM_PORT=45004

command -v docker >/dev/null || { echo "docker is not installed" >&2; exit 1; }
docker info >/dev/null 2>&1 || { echo "docker is not usable by this user (see T-030)" >&2; exit 1; }
command -v node >/dev/null || { echo "node not found (source tools/env.sh)" >&2; exit 1; }
[ -d "$OG_ROOT/api/node_modules/@aws-sdk" ] || { echo "run: npm --prefix api ci" >&2; exit 1; }

CONTAINERS=()
SHIM_PID=
cleanup() {
    [ -z "$SHIM_PID" ] || kill "$SHIM_PID" 2>/dev/null || true
    for c in "${CONTAINERS[@]}"; do
        docker logs "$c" >"$OUT/$c.log" 2>&1 || true
        docker rm -f "$c" >/dev/null 2>&1 || true
    done
}
trap cleanup EXIT

start() {  # name host-port container-port [docker run options...] image [command args...]
    local name="$PREFIX-$1" hport=$2 cport=$3
    shift 3
    docker rm -f "$name" >/dev/null 2>&1 || true
    docker run -d --name "$name" -p "127.0.0.1:$hport:$cport" "$@" >/dev/null
    CONTAINERS+=("$name")
}
await_port() {  # name url
    for _ in $(seq 1 60); do
        if curl -s -o /dev/null --max-time 1 "$2"; then return 0; fi
        sleep 0.5
    done
    echo "$1 did not start; see build/spike/$PREFIX-$1.log" >&2
    return 1
}

SERVICES=("$@")
[ ${#SERVICES[@]} -gt 0 ] || SERVICES=(cognito kms dynamodb sesv2 cloudwatch apigatewayv2 secretsmanager)
wants() { local s; for s in "${SERVICES[@]}"; do [ "$s" = "$1" ] && return 0; done; return 1; }

echo "Starting emulators..."
start moto $MOTO_PORT 5000 -e MOTO_COGNITO_IDP_USER_POOL_ENABLE_TOTP=true "$MOTO_IMAGE"
wants cognito && start cognito-local $COGNITO_LOCAL_PORT 9229 "$COGNITO_LOCAL_IMAGE"
wants kms && start local-kms $LOCAL_KMS_PORT 8080 "$LOCAL_KMS_IMAGE"
wants dynamodb && start dynamodb-local $DYNAMODB_LOCAL_PORT 8000 "$DYNAMODB_LOCAL_IMAGE" -jar DynamoDBLocal.jar -inMemory
await_port moto "http://127.0.0.1:$MOTO_PORT/moto-api/"
wants cognito && await_port cognito-local "http://127.0.0.1:$COGNITO_LOCAL_PORT/"
wants kms && await_port local-kms "http://127.0.0.1:$LOCAL_KMS_PORT/"
wants dynamodb && await_port dynamodb-local "http://127.0.0.1:$DYNAMODB_LOCAL_PORT/"
# Prototype of the proposed fallback: Moto behind moto_gap_shim.py (see its docstring).
python3 "$SPIKE_DIR/moto_gap_shim.py" $SHIM_PORT "http://127.0.0.1:$MOTO_PORT" 2>"$OUT/moto-gap-shim.log" &
SHIM_PID=$!
await_port moto-gap-shim "http://127.0.0.1:$SHIM_PORT/_shim/health"

: >"$OUT/results.jsonl"
VERSIONS="$OUT/versions.json"
cat >"$VERSIONS" <<EOF
{"moto": "$MOTO_IMAGE", "cognito-local": "$COGNITO_LOCAL_IMAGE", "local-kms": "$LOCAL_KMS_IMAGE",
 "dynamodb-local": "$DYNAMODB_LOCAL_IMAGE",
 "aws-sdk": "$(node -p "require('$OG_ROOT/api/node_modules/@aws-sdk/client-kms/package.json').version")",
 "aws-jwt-verify": "$(node -p "require('$OG_ROOT/api/node_modules/aws-jwt-verify/package.json').version")",
 "node": "$(node --version)"}
EOF

run() {  # service candidate endpoint-variable endpoint-url container
    local service=$1 candidate=$2 var=$3 url=$4 container=$5
    echo "== $service on $candidate ($var=$url)"
    env -u AWS_PROFILE -u AWS_DEFAULT_PROFILE -u AWS_SESSION_TOKEN -u AWS_ENDPOINT_URL \
        AWS_CONFIG_FILE=/dev/null AWS_SHARED_CREDENTIALS_FILE=/dev/null \
        AWS_ACCESS_KEY_ID=local AWS_SECRET_ACCESS_KEY=local AWS_REGION=us-east-1 \
        AWS_EC2_METADATA_DISABLED=true \
        "$var=$url" SPIKE_SERVICE="$service" SPIKE_CANDIDATE="$candidate" SPIKE_CONTAINER="$container" \
        SPIKE_MOTO_URL="http://127.0.0.1:$MOTO_PORT" \
        node "$SPIKE_DIR/$service.mjs" >>"$OUT/results.jsonl" \
        || echo "  $service.mjs exited with status $? on $candidate" >&2
}

MOTO="http://127.0.0.1:$MOTO_PORT"
SHIM="http://127.0.0.1:$SHIM_PORT"
wants cognito && run cognito moto AWS_ENDPOINT_URL_COGNITO_IDENTITY_PROVIDER "$MOTO" $PREFIX-moto
wants cognito && run cognito moto+shim AWS_ENDPOINT_URL_COGNITO_IDENTITY_PROVIDER "$SHIM" $PREFIX-moto
wants cognito && run cognito cognito-local AWS_ENDPOINT_URL_COGNITO_IDENTITY_PROVIDER "http://127.0.0.1:$COGNITO_LOCAL_PORT" $PREFIX-cognito-local
wants kms && run kms moto AWS_ENDPOINT_URL_KMS "$MOTO" $PREFIX-moto
wants kms && run kms local-kms AWS_ENDPOINT_URL_KMS "http://127.0.0.1:$LOCAL_KMS_PORT" $PREFIX-local-kms
wants dynamodb && run dynamodb moto AWS_ENDPOINT_URL_DYNAMODB "$MOTO" $PREFIX-moto
wants dynamodb && run dynamodb moto+shim AWS_ENDPOINT_URL_DYNAMODB "$SHIM" $PREFIX-moto
wants dynamodb && run dynamodb dynamodb-local AWS_ENDPOINT_URL_DYNAMODB "http://127.0.0.1:$DYNAMODB_LOCAL_PORT" $PREFIX-dynamodb-local
wants sesv2 && run sesv2 moto AWS_ENDPOINT_URL_SESV2 "$MOTO" $PREFIX-moto
wants sesv2 && run sesv2 moto+shim AWS_ENDPOINT_URL_SESV2 "$SHIM" $PREFIX-moto
wants cloudwatch && run cloudwatch moto AWS_ENDPOINT_URL_CLOUDWATCH "$MOTO" $PREFIX-moto
wants cloudwatch && run cloudwatch moto+shim AWS_ENDPOINT_URL_CLOUDWATCH "$SHIM" $PREFIX-moto
wants apigatewayv2 && run apigatewayv2 moto AWS_ENDPOINT_URL_APIGATEWAYV2 "$MOTO" $PREFIX-moto
wants apigatewayv2 && run apigatewayv2 moto+shim AWS_ENDPOINT_URL_APIGATEWAYV2 "$SHIM" $PREFIX-moto
wants secretsmanager && run secretsmanager moto AWS_ENDPOINT_URL_SECRETS_MANAGER "$MOTO" $PREFIX-moto
wants secretsmanager && run secretsmanager moto+shim AWS_ENDPOINT_URL_SECRETS_MANAGER "$SHIM" $PREFIX-moto

node "$SPIKE_DIR/matrix.mjs" "$OUT/results.jsonl" "$VERSIONS" | tee "$OUT/matrix.md"
