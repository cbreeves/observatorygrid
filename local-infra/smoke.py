#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""Smoke test of the local stack (docs/design/local-infra.md §7). Standard library only.

Drives the site's address (http://localhost:5173, which proxies /api to SAM local) like the browser
does, as the seeded users. Never logs tokens, cookies or profile data; it prints only check names.
Run through local-infra/smoke.sh. Options: --base URL (default http://localhost:5173).
"""
from __future__ import annotations

import argparse
import importlib.util
import json
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent


def _load(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


seed = _load("og_smoke_seed", HERE / "seed.py")  # users, password, TOTP, the application form
mail = _load("og_smoke_mail", HERE / "mail.py")

UA = "Mozilla/5.0 (local smoke test)"  # the usage collector drops requests that look like bots
SESSION_COOKIE = "__Host-og_session"


class Client:
    def __init__(self, base: str):
        self.base = base.rstrip("/")
        self.token: str | None = None
        self.cookie: str | None = None

    def call(self, method: str, path: str, body=None, *, auth: bool = True, extra: dict | None = None):
        headers = {"user-agent": UA, "x-og-request": "1", "origin": self.base}
        if auth and self.token:
            headers["authorization"] = f"Bearer {self.token}"
        if extra:
            headers.update(extra)
        data = None
        if body is not None:
            data = json.dumps(body).encode()
            headers["content-type"] = "application/json"
        req = urllib.request.Request(self.base + path, data=data, method=method, headers=headers)
        try:
            with urllib.request.urlopen(req, timeout=120) as resp:  # nosec B310: base is http(s), checked in main()
                status, raw, set_cookies = resp.status, resp.read(), resp.headers.get_all("set-cookie") or []
        except urllib.error.HTTPError as err:
            status, raw, set_cookies = err.code, err.read(), err.headers.get_all("set-cookie") or []
        try:
            parsed = json.loads(raw) if raw else None
        except ValueError:
            parsed = None
        return status, parsed, set_cookies

    def sign_in(self, email: str, totp_secret: str | None = None):
        status, out, cookies = self.call("POST", "/api/auth/login", {"email": email, "password": seed.PASSWORD}, auth=False)
        if status == 200 and out and out.get("next") == "mfa":
            if not totp_secret:
                raise AssertionError("asked for a second step, and no TOTP secret is known")
            status, out, cookies = self.call("POST", "/api/auth/mfa/challenge",
                                             {"challenge": out["challenge"], "code": seed.totp(totp_secret)}, auth=False)
        if status != 200 or not out or "token" not in out:
            raise AssertionError(f"sign-in answered {status}")
        self.token = out["token"]
        for c in cookies:
            if c.startswith(SESSION_COOKIE + "="):
                self.cookie = c.split(";", 1)[0]
        return out


results: list[tuple[str, bool]] = []


def check(name: str, fn) -> object:
    try:
        value = fn()
        print(f"ok      {name}")
        results.append((name, True))
        return value
    except Exception as err:  # noqa: BLE001 (a smoke test reports every kind of failure)
        print(f"FAILED  {name}: {type(err).__name__}: {err}")
        results.append((name, False))
        return None


def expect(cond, message: str) -> None:
    if not cond:
        raise AssertionError(message)


def expect_status(got, want, what: str) -> None:
    expect(got == want, f"{what}: expected HTTP {want}, got {got}")


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--base", default="http://localhost:5173")
    args = parser.parse_args(argv)
    base = args.base
    if not base.startswith(("http://", "https://")):
        parser.error("--base must be an http(s) URL")

    state_path = HERE / ".generated" / "seed-state.json"
    totp_secret = json.loads(state_path.read_text()).get("totpSecret") if state_path.exists() else None
    emails = {u["key"]: u["email"] for u in seed.USERS}
    clients = {key: Client(base) for key in emails}

    def site_and_csp():
        req = urllib.request.Request(base + "/", headers={"user-agent": UA})
        with urllib.request.urlopen(req, timeout=30) as resp:  # nosec B310: base is http(s), checked in main()
            expect("script-src 'self'" in (resp.headers.get("content-security-policy") or ""), "no Content-Security-Policy")
            expect(resp.headers.get("x-content-type-options") == "nosniff", "no X-Content-Type-Options")
            expect("<div id=\"root\">" in resp.read().decode(), "not the site's index.html")
        req = urllib.request.Request(base + "/some/client/route", headers={"user-agent": UA})
        with urllib.request.urlopen(req, timeout=30) as resp:  # nosec B310: base is http(s), checked in main()
            expect("<div id=\"root\">" in resp.read().decode(), "no single-page fallback")
    check("site serves index.html with the security headers, and the SPA fallback", site_and_csp)

    def providers():
        status, out, _ = clients["user"].call("GET", "/api/auth/providers", auth=False)
        expect_status(status, 200, "GET /api/auth/providers")
    check("the API answers through the site's /api proxy (public route)", providers)

    check("unauthenticated GET /api/me is refused", lambda: expect_status(clients["user"].call("GET", "/api/me", auth=False)[0], 401, "GET /api/me"))

    signed_in = {}
    for key, email in emails.items():
        label = "sign in as %s%s" % (key, " (password, then the TOTP challenge)" if key == "admin" else "")
        signed_in[key] = check(label, lambda key=key, email=email: clients[key].sign_in(email, totp_secret) and True)

    def refresh(key):
        c = clients[key]
        expect(c.cookie, "no session cookie from sign-in")
        status, out, _ = c.call("POST", "/api/auth/refresh", auth=False, extra={"cookie": c.cookie})
        expect_status(status, 200, "POST /api/auth/refresh")
        expect(out and "token" in out, "no token after refresh")
        c.token = out["token"]
    check("refresh the session (user)", lambda: refresh("user"))

    me = {}

    def get_me(key):
        status, out, _ = clients[key].call("GET", "/api/me")
        expect_status(status, 200, "GET /api/me")
        me[key] = out
        expect("authenticated" in out["permissions"], "permissions lack 'authenticated'")
        return out
    for key in emails:
        if signed_in.get(key):
            check(f"GET /api/me as {key}", lambda key=key: get_me(key))
    check("features seeded on for everyone (me.features)", lambda: expect("usage-counting" in me["user"]["features"] and "researchers" in me["user"]["features"], f"features: {me['user']['features']}"))
    check("reviewer holds researchers:review, user does not",
          lambda: expect("researchers:review" in me["reviewer"]["permissions"] and "researchers:review" not in me["user"]["permissions"], "permissions differ from the seed"))
    check("researcher (approved at seed) holds the researcher permission", lambda: expect("researcher" in me["researcher"]["permissions"], f"permissions: {me['researcher']['permissions']}"))

    def profile():
        c = clients["user"]
        status, before, _ = c.call("GET", "/api/profile")
        expect_status(status, 200, "GET /api/profile")
        status, after, _ = c.call("PATCH", "/api/profile", {"givenName": "Uma", "familyName": "Smoke"})
        expect_status(status, 200, "PATCH /api/profile")
        expect(after.get("familyName") == "Smoke", "the change was not stored")
        status, again, _ = c.call("GET", "/api/profile")
        expect(again.get("familyName") == "Smoke", "the change was not read back")
        # (the changed name stays: the application below is found in the queue by it)
    check("profile: read, update, read back (user)", profile)

    def admin_only():
        for path in ("/api/admin/roles", "/api/admin/features", "/api/admin/routes"):
            status, _, _ = clients["admin"].call("GET", path)
            expect_status(status, 200, f"admin GET {path}")
            for key in ("user", "reviewer", "researcher"):
                status, _, _ = clients[key].call("GET", path)
                expect_status(status, 403, f"{key} GET {path}")
    check("admin endpoints: allowed for admin, refused (403) for user, reviewer, researcher", admin_only)

    def routes_tab():
        status, out, _ = clients["admin"].call("GET", "/api/admin/routes")
        expect_status(status, 200, "GET /api/admin/routes")
        expect(len(json.dumps(out)) > 500, "the Routes tab came back empty")
    check("admin Routes tab lists the routes (API Gateway GetRoutes)", routes_tab)

    app_id: dict = {}

    def submit():
        form = dict(seed.APPLICATION_FORM, noticeVersion=seed.common_env(json.loads((HERE / ".generated" / "env.json").read_text()))["RESEARCHER_NOTICE_VERSION"], confirmAccurate=True)
        status, out, _ = clients["user"].call("POST", "/api/researcher/application", form)
        expect(status in (200, 201), f"POST /api/researcher/application answered {status}: {(out or {}).get('error')} {(out or {}).get('fields', '')}")
    check("user submits a researcher application", submit)

    def find_in_queue():
        # The applicant's own answer carries no id; the reviewer's queue lists the pending ones.
        status, out, _ = clients["reviewer"].call("GET", "/api/researcher-applications")
        expect_status(status, 200, "GET /api/researcher-applications")
        given, family = [u for u in seed.USERS if u["key"] == "user"][0]["givenName"], "Smoke"
        mine = [a for a in out["applications"] if a["status"] == "pending" and a["name"] == f"{given} {family}"]
        expect(len(mine) == 1, f"expected one pending application of the user in the queue, found {len(mine)}")
        app_id["id"] = mine[0]["id"]
    check("it appears in the reviewer's queue", find_in_queue)

    def approve():
        c = clients["reviewer"]
        status, out, _ = c.call("GET", f"/api/researcher-applications/{app_id['id']}")
        expect_status(status, 200, "GET application detail")
        version = (out.get("application") or out).get("version")
        status, out, _ = c.call("POST", f"/api/researcher-applications/{app_id['id']}/decision", {"decision": "approve", "version": version})
        expect_status(status, 200, "POST decision")
    if app_id:
        check("reviewer approves it", approve)

    def becomes_researcher():
        c = clients["user"]
        c.sign_in(emails["user"])
        status, out, _ = c.call("GET", "/api/me")
        expect_status(status, 200, "GET /api/me")
        expect("researcher" in out["permissions"], f"permissions after approval: {out['permissions']}")
    if app_id:
        check("the next call as that user carries the researcher permission", becomes_researcher)

    def decision_email():
        mails = mail.fetch()
        expect(any(emails["user"] in m["to"] and "approved" in m["subject"].lower() for m in mails),
               f"no approval email to the user among {len(mails)} captured (local-infra/mail.sh lists them)")
    if app_id:
        check("a decision email to the user was captured (local-infra/mail.sh)", decision_email)

    def counters():
        c = clients["admin"]
        day = datetime.now(timezone.utc).date().isoformat()

        def total():
            status, out, _ = c.call("GET", f"/api/usage/counters?from={day}&to={day}&bucket=day")
            expect_status(status, 200, "GET /api/usage/counters")
            return out["totals"]["views"]
        before = total()
        status, _, _ = clients["user"].call("POST", "/api/usage/view", {"page": "/", "entry": True})
        expect_status(status, 204, "POST /api/usage/view")
        for _ in range(10):  # the write lands when the collector's invocation ends
            if total() > before:
                return
            time.sleep(1)
        raise AssertionError("the page-view counter did not increase")
    check("usage counters increment after a page view", counters)

    def lambda_metrics():
        now = datetime.now(timezone.utc).replace(second=0, microsecond=0)
        frm, to = now - timedelta(days=1), now
        q = f"from={frm.strftime('%Y-%m-%dT%H:%M:%SZ')}&to={to.strftime('%Y-%m-%dT%H:%M:%SZ')}&period=3600"
        status, out, _ = clients["admin"].call("GET", f"/api/usage/lambda?{q}")
        expect_status(status, 200, "GET /api/usage/lambda")
        expect(out["functions"], "no functions")
        expect(any(sum(f["invocations"]) > 0 for f in out["functions"]), "the synthetic metrics are missing (seed.py --metrics)")
    check("Lambda metrics endpoint answers with the synthetic data", lambda_metrics)

    def flag_off():
        admin, user = clients["admin"], clients["user"]
        status, _, _ = admin.call("PUT", "/api/admin/features/usage-counting", {"state": "off"})
        expect_status(status, 200, "turn usage-counting off")
        try:
            status, _, _ = user.call("POST", "/api/usage/view", {"page": "/"})
            expect_status(status, 404, "route of a flag that is off")
        finally:
            status, _, _ = admin.call("PUT", "/api/admin/features/usage-counting", {"state": "everyone"})
            expect_status(status, 200, "turn usage-counting back on")
        status, _, _ = user.call("POST", "/api/usage/view", {"page": "/"})
        expect_status(status, 204, "route after the flag is on again")
    check("a flag turned off makes its route 404 (and on again restores it)", flag_off)

    failed = [name for name, ok in results if not ok]
    print(f"\n{len(results) - len(failed)} of {len(results)} checks passed" + (f"; {len(failed)} FAILED" if failed else ""))
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
