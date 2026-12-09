# SPDX-License-Identifier: Apache-2.0
"""Moto gap shim (docs/design/local-infra.md §2.2), from the T-031 prototype.

A small HTTP proxy between the AWS SDK and Moto. Every request is forwarded
unchanged, except three that Moto 5.2.7 cannot answer (each makes it fail with
HTTP 500):

- CloudWatch GetMetricData (AWS JSON 1.0) with a percentile statistic (p50):
  Moto has no percentiles, so pNN is replaced with Average. Local metrics are
  synthetic anyway.
- Cognito RevokeToken: not implemented in Moto. Answered with success, so
  sign-out works; the refresh token is not actually revoked locally.
- Cognito ResendConfirmationCode: not implemented in Moto. Answered with
  success; Moto confirms sign-ups with any code, so nothing is lost.

The API code is unchanged: only its endpoint variables point here.

    python3 moto_gap_shim.py LISTEN_PORT UPSTREAM_URL [BIND_ADDRESS]

Listens on BIND_ADDRESS (default 127.0.0.1; compose binds 0.0.0.0 inside its
container and publishes the port on 127.0.0.1 only). The upstream must be on
localhost or be the compose service "moto". GET /_shim/health
answers 200 for readiness checks.
"""
import http.server
import json
import re
import sys
import urllib.error
import urllib.parse
import urllib.request

PERCENTILE = re.compile(r"^p\d{1,2}(\.\d+)?$")
HOP_HEADERS = {"host", "content-length", "connection", "transfer-encoding", "accept-encoding"}
COGNITO = "AWSCognitoIdentityProviderService."


def rewrite_get_metric_data(body: bytes) -> bytes:
    request = json.loads(body or b"{}")
    for query in request.get("MetricDataQueries", []):
        stat = query.get("MetricStat", {})
        if PERCENTILE.match(stat.get("Stat", "")):
            stat["Stat"] = "Average"
    return json.dumps(request).encode()


def mask(address: str) -> str:
    local, _, domain = address.partition("@")
    return f"{local[:1]}***@{domain[:1]}***" if domain else "***"


def local_answer(target: str, body: bytes) -> dict | None:
    """The answer for a call Moto lacks, or None to forward the request."""
    if target == COGNITO + "RevokeToken":
        return {}
    if target == COGNITO + "ResendConfirmationCode":
        username = json.loads(body or b"{}").get("Username", "")
        return {"CodeDeliveryDetails": {"Destination": mask(username), "DeliveryMedium": "EMAIL", "AttributeName": "email"}}
    return None


def make_handler(upstream: str):
    class Handler(http.server.BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def _reply(self, status: int, headers, payload: bytes) -> None:
            self.send_response(status)
            for k, v in headers:
                if k.lower() not in HOP_HEADERS:
                    self.send_header(k, v)
            self.send_header("content-length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

        def _handle(self) -> None:
            if self.path == "/_shim/health":
                self._reply(200, [], b"ok")
                return
            body = self.rfile.read(int(self.headers.get("content-length") or 0))
            target = self.headers.get("x-amz-target", "")
            answer = local_answer(target, body)
            if answer is not None:
                self._reply(200, [("content-type", "application/x-amz-json-1.1")], json.dumps(answer).encode())
                return
            if target.endswith(".GetMetricData") and "json" in self.headers.get("content-type", ""):
                body = rewrite_get_metric_data(body)
            headers = {k: v for k, v in self.headers.items() if k.lower() not in HOP_HEADERS}
            req = urllib.request.Request(upstream + self.path, data=body if body else None, headers=headers, method=self.command)
            try:
                with urllib.request.urlopen(req, timeout=30) as res:  # nosec B310: main() allows only an http(s) upstream on localhost
                    self._reply(res.status, res.headers.items(), res.read())
            except urllib.error.HTTPError as err:
                self._reply(err.code, err.headers.items(), err.read())

        do_GET = do_POST = do_PUT = do_PATCH = do_DELETE = do_HEAD = _handle  # noqa: N815 (http.server naming)

        def log_message(self, fmt, *args):
            sys.stderr.write("shim: " + fmt % args + "\n")

    return Handler


def main() -> None:
    port, upstream = int(sys.argv[1]), sys.argv[2].rstrip("/")
    bind = sys.argv[3] if len(sys.argv) > 3 else "127.0.0.1"
    parsed = urllib.parse.urlparse(upstream)
    if parsed.scheme not in ("http", "https") or parsed.hostname not in ("localhost", "127.0.0.1", "moto"):
        sys.exit("upstream must be an http(s) URL on localhost or the compose service moto")
    http.server.ThreadingHTTPServer((bind, port), make_handler(upstream)).serve_forever()


if __name__ == "__main__":
    main()
