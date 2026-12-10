#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""Captured email (docs/design/local-infra.md §6): the emulator keeps every message the API "sent"
(SES v2 SendEmail) and nothing leaves the machine. Standard library only.

    local-infra/mail.sh          list, newest first
    local-infra/mail.sh <n>      show message n (the number in the list)
"""
from __future__ import annotations

import json
import os
import sys
import urllib.request

# The shim forwards /moto-api/* to Moto. Local only: guard.py (run by mail.sh) has checked the environment.
BASE = os.environ.get("AWS_ENDPOINT_URL_SESV2", "http://127.0.0.1:5001").rstrip("/")


def fetch() -> list[dict]:
    """Captured messages, oldest first, as {to, from, subject, body, at}."""
    if not BASE.startswith(("http://", "https://")):
        raise SystemExit(f"AWS_ENDPOINT_URL_SESV2 must be an http(s) URL, not {BASE!r}")
    with urllib.request.urlopen(f"{BASE}/moto-api/data.json", timeout=15) as resp:  # nosec B310: http(s) only, checked above
        data = json.load(resp)
    out = []
    for m in data.get("ses", {}).get("Message", []):
        dest = m.get("destinations") or {}
        to = dest.get("ToAddresses", []) if isinstance(dest, dict) else dest
        body = m.get("body")
        if isinstance(body, dict):  # the SES v2 body, if the emulator keeps it structured
            body = (body.get("text") or {}).get("data") or (body.get("html") or {}).get("data") or json.dumps(body)
        out.append({"to": ", ".join(to), "from": m.get("source", ""), "subject": m.get("subject", ""),
                    "body": body or "", "at": str(m.get("sent_timestamp") or m.get("timestamp") or "")})
    return out


def main(argv: list[str]) -> int:
    if len(argv) > 1 or (argv and argv[0] in ("-h", "--help")):
        print(__doc__.strip().split("\n\n", 1)[1])
        return 0 if argv else 2
    try:
        mails = fetch()
    except OSError as err:
        print(f"mail: cannot reach the emulator ({err}); is the stack up? (local-infra/up.sh)", file=sys.stderr)
        return 1
    newest_first = list(enumerate(mails, 1))[::-1]  # numbers are stable: 1 is the oldest message
    if not argv:
        if not mails:
            print("no captured email")
        for n, m in newest_first:
            print(f"{n:>3}  {m['at'][:19]:<19}  to {m['to']:<34}  {m['subject']}")
        return 0
    if not argv[0].isdigit() or not 1 <= int(argv[0]) <= len(mails):
        print(f"mail: no message {argv[0]} ({len(mails)} captured)", file=sys.stderr)
        return 1
    m = mails[int(argv[0]) - 1]
    date = f"Date:    {m['at']}\n" if m["at"] else ""  # the emulator does not always keep a time
    print(f"From:    {m['from']}\nTo:      {m['to']}\n{date}Subject: {m['subject']}\n\n{m['body']}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
