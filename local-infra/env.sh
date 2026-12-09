# SPDX-License-Identifier: Apache-2.0
# Source this file (every local-infra script does, through lib.sh). It points the AWS SDK and CLI at
# the local emulators on this machine, with dummy credentials. guard.py then refuses to go on unless
# that is true (docs/design/local-infra.md §5). Host-side ports match compose.yaml.
unset AWS_PROFILE AWS_DEFAULT_PROFILE AWS_SESSION_TOKEN AWS_SECURITY_TOKEN AWS_ENDPOINT_URL \
      AWS_WEB_IDENTITY_TOKEN_FILE AWS_ROLE_ARN AWS_CONTAINER_CREDENTIALS_RELATIVE_URI AWS_CONTAINER_CREDENTIALS_FULL_URI
export AWS_ACCESS_KEY_ID=local
export AWS_SECRET_ACCESS_KEY=local
export AWS_REGION=us-east-1
export AWS_DEFAULT_REGION=us-east-1
# Never read ~/.aws.
export AWS_CONFIG_FILE=/dev/null
export AWS_SHARED_CREDENTIALS_FILE=/dev/null
export AWS_EC2_METADATA_DISABLED=true
export SAM_CLI_TELEMETRY=0

export AWS_ENDPOINT_URL_DYNAMODB=http://127.0.0.1:5001
export AWS_ENDPOINT_URL_COGNITO_IDENTITY_PROVIDER=http://127.0.0.1:5001
export AWS_ENDPOINT_URL_SESV2=http://127.0.0.1:5001
export AWS_ENDPOINT_URL_CLOUDWATCH=http://127.0.0.1:5001
export AWS_ENDPOINT_URL_APIGATEWAYV2=http://127.0.0.1:5001
export AWS_ENDPOINT_URL_SECRETS_MANAGER=http://127.0.0.1:5001
export AWS_ENDPOINT_URL_KMS=http://127.0.0.1:4599
