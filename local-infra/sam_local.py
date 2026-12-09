#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""Run SAM CLI with HTTP API (payload 2.0) request headers lower-cased, as API Gateway sends them.

    local-infra/.venv/bin/python local-infra/sam_local.py local start-api ...   (same arguments as `sam`)

API Gateway HTTP APIs give Lambda (functions and REQUEST authorizers) header names in lower case,
and the API reads them that way (`headers['x-og-request']`, `headers.authorization`). `sam local
start-api` (1.174.1) passes them in the client's or Flask's capitalisation (`X-Og-Request`), so every
CSRF-checked route and every authorized call would fail locally. This fixes the event, not the API:
no local-only code path in the handlers (docs/design/local-infra.md §3). Used by up.sh.
"""
import sys

from samcli.cli.main import cli
from samcli.local.apigw import event_constructor

_original = event_constructor._event_http_headers


def _lower_case_headers(flask_request, port):
    headers = {}
    for name, value in _original(flask_request, port).items():
        key = name.lower()
        # Repeated headers are joined with commas, as API Gateway does for payload format 2.0.
        headers[key] = f"{headers[key]},{value}" if key in headers else value
    return headers


event_constructor._event_http_headers = _lower_case_headers

if __name__ == "__main__":
    sys.argv[0] = "sam"
    sys.exit(cli())
