# SPDX-License-Identifier: Apache-2.0
"""Tests of `deploy.py authz-bootstrap` against a fake `aws` executable.

The fake records every invocation as a JSON line and answers from canned
scenarios, so nothing here talks to AWS.
"""
import json
import os
import re
import stat
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
DEPLOY = ROOT / "infrastructure" / "deploy.py"

FAKE_AWS = r'''#!/usr/bin/env python3
import json, os, sys
args = sys.argv[1:]
with open(os.environ["FAKE_AWS_LOG"], "a") as f:
    f.write(json.dumps(args) + "\n")
cfg = json.load(open(os.environ["FAKE_AWS_CONFIG"]))
svc, op = args[0], args[1]
def fail(msg):
    sys.stderr.write(msg + "\n"); sys.exit(254)
if svc == "cloudformation":
    key = [a for a in args if "OutputKey" in a][0]
    stack = args[args.index("--stack-name") + 1]
    out = cfg["outputs"].get(stack.rsplit("-", 1)[-1], {}).get(key.split("'")[1])
    if out is None: fail("None")
    print(out); sys.exit(0)
if (svc, op) == ("cognito-idp", "list-users"):
    print(json.dumps({"Users": cfg["users"]}))
elif (svc, op) == ("cognito-idp", "admin-get-user"):
    print(json.dumps({"UserMFASettingList": cfg["mfa"]}))
elif (svc, op) == ("cognito-idp", "get-group"):
    if cfg["group_exists"]: print("{}")
    else: fail("An error occurred (ResourceNotFoundException) when calling GetGroup")
elif (svc, op) == ("dynamodb", "scan"):
    meta = args[args.index("--projection-expression") + 1] == "pk, #uses"
    items = [i for i in cfg.get("table", [])
             if (i["sk"]["S"] == "META" and i["pk"]["S"].startswith("PERM#")) == meta]
    print(json.dumps({"Items": items}))
elif (svc, op) == ("dynamodb", "update-item") and "PERM#" in args[args.index("--key") + 1]:
    key = args[args.index("--key") + 1]
    name = json.loads(key)["pk"]["S"][len("PERM#"):]
    with open(os.environ["FAKE_AWS_LOG"]) as f:
        tries = sum(1 for l in f if key in json.loads(l))
    if name in cfg.get("conflict_once", []) and tries == 1:
        fail("An error occurred (ConditionalCheckFailedException) when calling UpdateItem")
    print("{}")
elif (svc, op) == ("lambda", "invoke"):
    with open(args[-1], "w") as f:
        f.write(cfg.get("invoke_result", "{}"))
    print(json.dumps({"StatusCode": 200}))
elif (svc, op) == ("dynamodb", "put-item"):
    item = json.loads(args[args.index("--item") + 1])
    if cfg["existing"] == "all" or item["pk"]["S"] in cfg["existing"]:
        fail("An error occurred (ConditionalCheckFailedException) when calling PutItem")
    print("{}")
else:
    print("{}")
'''

RESEARCHER_ROUTES = ["GET /api/researcher/application", "POST /api/researcher/application",
                     "PUT /api/researcher/application", "POST /api/researcher/application/withdraw"]
REVIEW_ROUTES = ["GET /api/researcher-applications", "GET /api/researcher-applications/{id}",
                 "POST /api/researcher-applications/{id}/decision",
                 "POST /api/researcher-applications/{id}/email-preview",
                 "PUT /api/researcher-applications/{id}/resubmission"]
INBOX_ROUTES = ["GET /api/admin/inbox", "GET /api/admin/inbox/count", "GET /api/admin/inbox/{id}",
                "PUT /api/admin/inbox/{id}", "POST /api/admin/inbox/{id}/replies", "PUT /api/admin/inbox/{id}/issue"]

EQUIPMENT_ROUTES = ["GET /api/equipment",
                    "POST /api/equipment/items/{id}", "PUT /api/equipment/items/{id}", "DELETE /api/equipment/items/{id}",
                    "POST /api/equipment/trains/{id}", "PUT /api/equipment/trains/{id}", "DELETE /api/equipment/trains/{id}",
                    "POST /api/equipment/sites/{id}", "PUT /api/equipment/sites/{id}", "DELETE /api/equipment/sites/{id}",
                    "PUT /api/equipment/profile"]

REQUESTS_ROUTES = ["GET /api/requests/mine", "POST /api/requests",
                   "PUT /api/requests/{id}", "DELETE /api/requests/{id}",
                   "POST /api/requests/{id}/publish", "POST /api/requests/{id}/close",
                   "POST /api/requests/{id}/cancel", "GET /api/requests/{id}/commitments"]
REQUESTS_OBSERVER_ROUTES = ["GET /api/requests/search", "GET /api/requests/committed",
                            "POST /api/requests/{id}/commitments", "PUT /api/requests/{id}/commitments",
                            "POST /api/requests/{id}/commitments/withdraw", "GET /api/requests/{id}/researcher"]
REQUESTS_SHARED_ROUTES = ["GET /api/requests/{id}"]
MODERATION_ROUTES = ["GET /api/admin/requests", "GET /api/admin/requests/{id}/responses", "POST /api/admin/requests/{id}/unpublish"]
RESPONSES_OBSERVER_ROUTES = ["POST /api/requests/{id}/responses", "GET /api/responses/mine",
                             "PUT /api/responses/{id}", "DELETE /api/responses/{id}",
                             "POST /api/responses/{id}/license", "POST /api/responses/{id}/uploads",
                             "POST /api/responses/{id}/uploads/{uid}/parts", "GET /api/responses/{id}/uploads/{uid}/parts",
                             "POST /api/responses/{id}/uploads/{uid}/complete", "DELETE /api/responses/{id}/uploads/{uid}",
                             "DELETE /api/responses/{id}/files/{fid}", "POST /api/responses/{id}/files/{fid}/inspect",
                             "POST /api/responses/{id}/submit"]
RESPONSES_RESEARCHER_ROUTES = ["GET /api/requests/{id}/responses", "POST /api/responses/{id}/received"]
RESPONSES_SHARED_ROUTES = ["GET /api/responses/{id}", "GET /api/responses/{id}/comments", "POST /api/responses/{id}/comments",
                          "DELETE /api/responses/{id}/comments/{cid}", "GET /api/responses/{id}/analysis",
                          "GET /api/responses/{id}/photometry"]
RESPONSES_MODERATION_ROUTES = ["POST /api/responses/{id}/remove", "POST /api/responses/{id}/analysis/rerun"]
RESPONSES_ROUTES = RESPONSES_OBSERVER_ROUTES + RESPONSES_RESEARCHER_ROUTES + RESPONSES_SHARED_ROUTES + RESPONSES_MODERATION_ROUTES

USER = {"Username": "user-1", "Attributes": [{"Name": "sub", "Value": "sub-123"},
                                             {"Name": "email", "Value": "me@example.com"}]}
MUTATING = {("cognito-idp", "create-group"), ("cognito-idp", "admin-add-user-to-group"),
            ("dynamodb", "put-item"), ("dynamodb", "update-item"),
            ("dynamodb", "transact-write-items")}


class BootstrapTest(unittest.TestCase):
    def run_step(self, *extra, users=(USER,), mfa=("SOFTWARE_TOKEN_MFA",), group_exists=False,
                 existing=(), outputs=None, step="authz-bootstrap", table=(), conflict_once=(),
                 invoke_result="{}"):
        with tempfile.TemporaryDirectory() as tmp:
            tmp = Path(tmp)
            aws = tmp / "aws"
            aws.write_text(FAKE_AWS)
            aws.chmod(aws.stat().st_mode | stat.S_IXUSR)
            (tmp / "config.json").write_text(json.dumps({
                "outputs": outputs if outputs is not None else
                {"api": {"AuthzTableName": "authz-table"}, "identity": {"UserPoolId": "pool-1"}},
                "users": list(users), "mfa": list(mfa), "group_exists": group_exists,
                "existing": existing if existing == "all" else list(existing),
                "table": list(table), "conflict_once": list(conflict_once),
                "invoke_result": invoke_result}))
            env = dict(os.environ, PATH=f"{tmp}{os.pathsep}{os.environ['PATH']}",
                       FAKE_AWS_LOG=str(tmp / "log"), FAKE_AWS_CONFIG=str(tmp / "config.json"))
            result = subprocess.run(
                [sys.executable, "-I", str(DEPLOY), step,
                 *(["--admin-email", "me@example.com"] if step == "authz-bootstrap" else []), *extra],
                capture_output=True, text=True, env=env)
            log = tmp / "log"
            calls = [json.loads(l) for l in log.read_text().splitlines()] if log.exists() else []
            return result, calls

    @staticmethod
    def mutations(calls):
        return [c for c in calls if (c[0], c[1]) in MUTATING]

    def test_issues_the_expected_commands(self):
        result, calls = self.run_step()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn(["cognito-idp", "list-users", "--region", "us-east-2", "--user-pool-id",
                       "pool-1", "--filter", 'email = "me@example.com"', "--output", "json"], calls)
        creates = [c for c in calls if c[1] == "create-group"]
        self.assertEqual([c[c.index("--group-name") + 1] for c in creates], ["admin", "researcher"])
        items = [json.loads(c[c.index("--item") + 1]) for c in calls if c[1] == "put-item"]
        puts = {(i["pk"]["S"], i["sk"]["S"]): i for i in items}
        self.assertEqual(len(puts), len(items), "no item is put twice")
        admin_routes = sorted(
            k for k in re.findall(r"^\s*RouteKey:\s*(.+?)\s*$", (ROOT / "infrastructure" / "api.yaml").read_text(), re.M)
            if k.split(" ", 1)[-1].startswith("/api/admin/"))
        self.assertIn("GET /api/admin/permissions", admin_routes)
        self.assertEqual(set(puts), {
            ("PERM#admin", "META"), ("ROLE#admin", "PERM#admin"),
            ("PERM#usage:read", "META"), ("ROLE#admin", "PERM#usage:read"),
            ("ROUTE#GET /api/profile", "META"), ("ROUTE#PATCH /api/profile", "META"),
            ("ROUTE#GET /api/me", "META"),
            ("ROUTE#GET /api/usage/counters", "META"), ("ROUTE#GET /api/usage/lambda", "META"),
            ("PERM#researcher", "META"), ("ROLE#researcher", "PERM#researcher"),
            ("PERM#researchers:review", "META"), ("ROLE#admin", "PERM#researchers:review"),
            ("PERM#observer", "META"), ("DEFAULTS", "PERM#observer"),
            ("ROLE#admin", "EXCL#observer"), ("ROLE#admin", "EXCL#researcher"),
            ("PERM#requests:create", "META"), ("ROLE#researcher", "PERM#requests:create"),
            ("PERM#requests:moderate", "META"), ("ROLE#admin", "PERM#requests:moderate"),
            *((f"ROUTE#{k}", "META") for k in REQUESTS_ROUTES),
            *((f"ROUTE#{k}", "META") for k in REQUESTS_OBSERVER_ROUTES),
            *((f"ROUTE#{k}", "META") for k in REQUESTS_SHARED_ROUTES),
            ("PERM#inbox:manage", "META"), ("ROLE#admin", "PERM#inbox:manage"),
            ("ROUTE#POST /api/contact/me", "META"),
            ("ROUTE#GET /api/costs", "META"),
            *((f"ROUTE#{k}", "META") for k in RESPONSES_ROUTES),
            *((f"ROUTE#{k}", "META") for k in RESEARCHER_ROUTES),
            *((f"ROUTE#{k}", "META") for k in REVIEW_ROUTES),
            *((f"ROUTE#{k}", "META") for k in EQUIPMENT_ROUTES),
            *((f"ROUTE#{k}", "META") for k in admin_routes)})
        self.assertTrue(set(INBOX_ROUTES) <= set(admin_routes))
        for k in admin_routes:
            expected = "inbox:manage" if k in INBOX_ROUTES else "admin"
            self.assertEqual(puts[(f"ROUTE#{k}", "META")]["permissions"], {"SS": [expected]}, k)
        # Contact: the signed-in submit needs a sign-in; the public one is not behind the authorizer.
        self.assertEqual(puts[("ROUTE#POST /api/contact/me", "META")]["permissions"], {"SS": ["authenticated"]})
        self.assertNotIn(("ROUTE#POST /api/contact", "META"), puts)
        # Platform costs: any signed-in user (the costs flag gates it in the API).
        self.assertEqual(puts[("ROUTE#GET /api/costs", "META")]["permissions"], {"SS": ["authenticated"]})
        self.assertEqual(puts[("ROLE#admin", "PERM#inbox:manage")]["grantedBy"], {"S": "bootstrap"})
        self.assertIn("description", puts[("PERM#inbox:manage", "META")])
        self.assertEqual(puts[("ROUTE#GET /api/me", "META")]["permissions"], {"SS": ["authenticated"]})
        for route in ("GET /api/usage/counters", "GET /api/usage/lambda"):
            self.assertEqual(puts[(f"ROUTE#{route}", "META")]["permissions"], {"SS": ["usage:read"]})
        self.assertEqual(puts[("ROLE#admin", "PERM#usage:read")]["grantedBy"], {"S": "bootstrap"})
        for route in RESEARCHER_ROUTES:
            self.assertEqual(puts[(f"ROUTE#{route}", "META")]["permissions"], {"SS": ["authenticated"]}, route)
        for route in REVIEW_ROUTES:
            self.assertEqual(puts[(f"ROUTE#{route}", "META")]["permissions"], {"SS": ["researchers:review"]}, route)
        # Equipment routes need observer (the default grant), so admins (excluded) are refused.
        for route in EQUIPMENT_ROUTES:
            self.assertEqual(puts[(f"ROUTE#{route}", "META")]["permissions"], {"SS": ["observer"]}, route)
        # Science requests: researchers create them; the moderation routes are admin routes (above).
        for route in REQUESTS_ROUTES:
            self.assertEqual(puts[(f"ROUTE#{route}", "META")]["permissions"], {"SS": ["requests:create"]}, route)
        # Observers search, commit and see researcher details (observer, so admins are refused); the request
        # detail serves owners and observers, and the function decides.
        for route in REQUESTS_OBSERVER_ROUTES:
            self.assertEqual(puts[(f"ROUTE#{route}", "META")]["permissions"], {"SS": ["observer"]}, route)
        for route in REQUESTS_SHARED_ROUTES:
            self.assertEqual(puts[(f"ROUTE#{route}", "META")]["permissions"], {"SS": ["authenticated"]}, route)
        for route in MODERATION_ROUTES:
            self.assertIn(route, admin_routes)
        # Responses: observers own theirs, the request owner reads and marks received, GET serves both (the
        # function decides), and removal needs requests:moderate.
        for routes, perm in ((RESPONSES_OBSERVER_ROUTES, "observer"), (RESPONSES_RESEARCHER_ROUTES, "requests:create"),
                             (RESPONSES_SHARED_ROUTES, "authenticated"), (RESPONSES_MODERATION_ROUTES, "requests:moderate")):
            for route in routes:
                self.assertEqual(puts[(f"ROUTE#{route}", "META")]["permissions"], {"SS": [perm]}, route)
        for key in [("ROLE#researcher", "PERM#researcher"), ("ROLE#admin", "PERM#researchers:review"),
                    ("ROLE#researcher", "PERM#requests:create"), ("ROLE#admin", "PERM#requests:moderate")]:
            self.assertEqual(puts[key]["grantedBy"], {"S": "bootstrap"}, key)
        for perm in ("researcher", "researchers:review", "requests:create", "requests:moderate"):
            self.assertIn("description", puts[(f"PERM#{perm}", "META")])
        self.assertIn("description", puts[("PERM#usage:read", "META")])
        self.assertEqual(puts[("PERM#observer", "META")]["description"],
                         {"S": "Observer: records equipment and can be matched to requests"})
        # Defaults carry no actor (the admin API writes none); exclusions name the bootstrap.
        self.assertNotIn("grantedBy", puts[("DEFAULTS", "PERM#observer")])
        for perm in ("observer", "researcher"):
            self.assertEqual(puts[("ROLE#admin", f"EXCL#{perm}")]["createdBy"], {"S": "bootstrap"})
        # Admin is never default-granted or excluded, and no role grants what it excludes.
        keys = set(puts)
        for pk, sk in keys:
            if pk == "DEFAULTS" or sk.startswith("EXCL#"):
                self.assertNotIn(sk.split("#", 1)[1], ("admin", "authenticated"), (pk, sk))
            if sk.startswith("EXCL#"):
                self.assertNotIn((pk, "PERM#" + sk[len("EXCL#"):]), keys, (pk, sk))
        for c in calls:
            if c[1] == "put-item":
                self.assertEqual(c[c.index("--condition-expression") + 1], "attribute_not_exists(pk)")
                self.assertEqual(c[c.index("--table-name") + 1], "authz-table")
        add = [c for c in calls if c[1] == "admin-add-user-to-group"][0]
        self.assertEqual(add[add.index("--username") + 1], "user-1")
        update = [c for c in calls if c[1] == "update-item"][0]
        self.assertEqual(json.loads(update[update.index("--key") + 1])["pk"], {"S": "USER#sub-123"})
        self.assertIn("tokensValidAfter", update[update.index("--update-expression") + 1])
        transact = [c for c in calls if c[1] == "transact-write-items"][0]
        items = json.loads(transact[transact.index("--transact-items") + 1])
        self.assertEqual(items[0]["Put"]["Item"]["actorSub"], {"S": "bootstrap"})
        self.assertEqual(items[1]["Update"]["Key"], {"pk": {"S": "CONFIG"}, "sk": {"S": "VERSION"}})
        self.assertNotIn("sub-123", result.stderr)

    def test_tokens_valid_after_is_epoch_seconds(self):
        before = time.time()
        result, calls = self.run_step()
        after = time.time()
        self.assertEqual(result.returncode, 0, result.stderr)
        update = [c for c in calls if c[1] == "update-item"][0]
        values = json.loads(update[update.index("--expression-attribute-values") + 1])
        number = values[":t"]["N"]
        self.assertRegex(number, r"^\d+$", "an integer")
        # Seconds, as compared with the token's iat; milliseconds would be ~1000x larger.
        self.assertGreaterEqual(int(number), int(before) - 5)
        self.assertLessEqual(int(number), int(after) + 5)

    def test_user_is_added_to_admin_group(self):
        _, calls = self.run_step()
        add = [c for c in calls if c[1] == "admin-add-user-to-group"]
        self.assertEqual(len(add), 1)
        self.assertEqual(add[0][add[0].index("--group-name") + 1], "admin")

    def test_audit_put_and_version_bump_are_one_conditional_transaction(self):
        _, calls = self.run_step()
        transacts = [c for c in calls if c[1] == "transact-write-items"]
        self.assertEqual(len(transacts), 1)
        items = json.loads(transacts[0][transacts[0].index("--transact-items") + 1])
        self.assertEqual(len(items), 2)
        self.assertEqual(items[0]["Put"]["ConditionExpression"], "attribute_not_exists(pk)")
        self.assertEqual(items[0]["Put"]["Item"]["pk"]["S"][:6], "AUDIT#")
        self.assertIn("Update", items[1])
        self.assertEqual(items[1]["Update"]["Key"], {"pk": {"S": "CONFIG"}, "sk": {"S": "VERSION"}})

    def test_missing_stack_output_fails_without_writes(self):
        for outputs in ({"identity": {"UserPoolId": "pool-1"}},
                        {"api": {"AuthzTableName": "authz-table"}}):
            result, calls = self.run_step(outputs=outputs)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("output", result.stderr)
            self.assertEqual(self.mutations(calls), [])

    def test_admin_routes_are_found_in_api_yaml(self):
        sys.path.insert(0, str(DEPLOY.parent))
        import deploy  # noqa: E402
        with tempfile.TemporaryDirectory() as tmp:
            (Path(tmp) / "api.yaml").write_text(
                "      RouteKey: GET /api/admin/users\n      RouteKey: PUT /api/admin/roles/{role}\n"
                "      RouteKey: GET /api/profile\n")
            original, deploy.INFRA = deploy.INFRA, Path(tmp)
            try:
                found = deploy.Deployer.api_routes(None, "/api/admin/")
            finally:
                deploy.INFRA = original
        self.assertEqual(found, ["GET /api/admin/users", "PUT /api/admin/roles/{role}"])

    def test_usage_read_routes_exist_in_api_yaml(self):
        sys.path.insert(0, str(DEPLOY.parent))
        import deploy  # noqa: E402
        found = deploy.Deployer.api_routes(None, "/api/usage/")
        for route in deploy.BOOTSTRAP_USAGE_READ_ROUTES:
            self.assertIn(route, found)
        # The public collector stays unmapped: it is not behind the authorizer.
        self.assertNotIn("POST /api/usage/view", deploy.BOOTSTRAP_USAGE_READ_ROUTES)

    def test_researcher_routes_are_the_applicant_routes_of_api_yaml(self):
        sys.path.insert(0, str(DEPLOY.parent))
        import deploy  # noqa: E402
        self.assertEqual(sorted(deploy.BOOTSTRAP_RESEARCHER_ROUTES), sorted(RESEARCHER_ROUTES))
        self.assertEqual(deploy.Deployer.api_routes(None, "/api/researcher/"), sorted(RESEARCHER_ROUTES))

    def test_review_routes_are_the_review_routes_of_api_yaml(self):
        sys.path.insert(0, str(DEPLOY.parent))
        import deploy  # noqa: E402
        self.assertEqual(sorted(deploy.BOOTSTRAP_REVIEW_ROUTES), sorted(REVIEW_ROUTES))
        self.assertEqual(deploy.Deployer.api_routes(None, "/api/researcher-applications"), sorted(REVIEW_ROUTES))

    def test_inbox_routes_are_the_inbox_routes_of_api_yaml(self):
        sys.path.insert(0, str(DEPLOY.parent))
        import deploy  # noqa: E402
        self.assertEqual(sorted(deploy.BOOTSTRAP_INBOX_ROUTES), sorted(INBOX_ROUTES))
        self.assertEqual(deploy.Deployer.api_routes(None, "/api/admin/inbox"), sorted(INBOX_ROUTES))
        self.assertEqual(deploy.Deployer.api_routes(None, "/api/contact"), ["POST /api/contact", "POST /api/contact/me"])
        self.assertEqual(deploy.BOOTSTRAP_CONTACT_ROUTES, ["POST /api/contact/me"])

    def test_equipment_routes_are_the_equipment_routes_of_api_yaml(self):
        sys.path.insert(0, str(DEPLOY.parent))
        import deploy  # noqa: E402
        self.assertEqual(sorted(deploy.BOOTSTRAP_EQUIPMENT_ROUTES), sorted(EQUIPMENT_ROUTES))
        self.assertEqual(deploy.Deployer.api_routes(None, "/api/equipment"), sorted(EQUIPMENT_ROUTES))

    def test_requests_routes_are_the_researcher_request_routes_of_api_yaml(self):
        sys.path.insert(0, str(DEPLOY.parent))
        import deploy  # noqa: E402
        self.assertEqual(sorted(deploy.BOOTSTRAP_REQUESTS_ROUTES), sorted(REQUESTS_ROUTES))
        self.assertEqual(sorted(deploy.BOOTSTRAP_REQUESTS_OBSERVER_ROUTES), sorted(REQUESTS_OBSERVER_ROUTES))
        self.assertEqual(deploy.BOOTSTRAP_REQUESTS_SHARED_ROUTES, REQUESTS_SHARED_ROUTES)
        self.assertEqual(deploy.Deployer.api_routes(None, "/api/requests"),
                         sorted(REQUESTS_ROUTES + REQUESTS_OBSERVER_ROUTES + REQUESTS_SHARED_ROUTES
                                + ["POST /api/requests/{id}/responses", "GET /api/requests/{id}/responses"]))
        self.assertEqual(deploy.Deployer.api_routes(None, "/api/admin/requests"), sorted(MODERATION_ROUTES))
        requirements = deploy.bootstrap_route_requirements(deploy.api_route_keys("/api/admin/"))
        for route in MODERATION_ROUTES:
            self.assertEqual(requirements[route], "admin", route)

    def test_responses_routes_are_the_responses_routes_of_api_yaml(self):
        sys.path.insert(0, str(DEPLOY.parent))
        import deploy  # noqa: E402
        self.assertEqual(sorted(deploy.BOOTSTRAP_RESPONSES_OBSERVER_ROUTES), sorted(RESPONSES_OBSERVER_ROUTES))
        self.assertEqual(sorted(deploy.BOOTSTRAP_RESPONSES_RESEARCHER_ROUTES), sorted(RESPONSES_RESEARCHER_ROUTES))
        self.assertEqual(deploy.BOOTSTRAP_RESPONSES_SHARED_ROUTES, RESPONSES_SHARED_ROUTES)
        self.assertEqual(deploy.BOOTSTRAP_RESPONSES_MODERATION_ROUTES, RESPONSES_MODERATION_ROUTES)
        in_template = deploy.Deployer.api_routes(None, "/api/responses") + [
            k for k in deploy.Deployer.api_routes(None, "/api/requests/") if k.endswith("/responses")]
        self.assertEqual(sorted(in_template), sorted(RESPONSES_ROUTES))

    def test_costs_routes_are_the_costs_routes_of_api_yaml(self):
        sys.path.insert(0, str(DEPLOY.parent))
        import deploy  # noqa: E402
        self.assertEqual(deploy.BOOTSTRAP_COSTS_ROUTES, ["GET /api/costs"])
        self.assertEqual(deploy.Deployer.api_routes(None, "/api/costs"), ["GET /api/costs"])

    def test_costs_fetch_invokes_the_fetch_function_once(self):
        outputs = {"api": {"CostsFetchFunctionName": "og-api-CostsFetchFunction-abc"}}
        result, calls = self.run_step(step="costs-fetch", outputs=outputs,
                                      invoke_result='{"ok":true,"months":13,"services":9,"days":8}')
        self.assertEqual(result.returncode, 0, result.stderr)
        invokes = [c for c in calls if (c[0], c[1]) == ("lambda", "invoke")]
        self.assertEqual(len(invokes), 1)
        self.assertEqual(invokes[0][invokes[0].index("--function-name") + 1], "og-api-CostsFetchFunction-abc")
        self.assertEqual(invokes[0][invokes[0].index("--region") + 1], "us-east-2")
        self.assertIn('"months":13', result.stdout)

    def test_costs_fetch_reports_a_failed_fetch(self):
        outputs = {"api": {"CostsFetchFunctionName": "fn"}}
        result, _ = self.run_step(step="costs-fetch", outputs=outputs,
                                  invoke_result='{"errorType":"CostsFetchFailed","errorMessage":"costs fetch failed: AccessDeniedException"}')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("the fetch failed", result.stderr)

    def test_costs_fetch_dry_run_invokes_nothing_and_review_is_refused(self):
        outputs = {"api": {"CostsFetchFunctionName": "fn"}}
        result, calls = self.run_step("--dry-run", step="costs-fetch", outputs=outputs)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual([c for c in calls if c[0] == "lambda"], [])
        self.assertIn("lambda invoke", result.stdout)
        result, calls = self.run_step("--review", step="costs-fetch", outputs=outputs)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual([c for c in calls if c[0] == "lambda"], [])

    def test_existing_group_is_not_recreated(self):
        _, calls = self.run_step(group_exists=True)
        self.assertEqual([c for c in calls if c[1] == "create-group"], [])

    def test_refuses_without_mfa(self):
        result, calls = self.run_step(mfa=())
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("TOTP", result.stderr)
        self.assertEqual(self.mutations(calls), [])

    def test_refuses_with_sms_mfa_only(self):
        result, calls = self.run_step(mfa=("SMS_MFA",))
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(self.mutations(calls), [])

    def test_refuses_unknown_email(self):
        result, calls = self.run_step(users=())
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("no user with email", result.stderr)
        self.assertEqual(self.mutations(calls), [])

    def test_rerun_is_idempotent(self):
        result, calls = self.run_step(group_exists=True, existing="all")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("already present", result.stdout)
        # Nothing overwritten: every put is conditional, and only the per-run writes remain.
        self.assertTrue(all("--condition-expression" in c for c in calls if c[1] == "put-item"))
        self.assertEqual(sorted(c[1] for c in self.mutations(calls) if c[1] != "put-item"),
                         ["admin-add-user-to-group", "transact-write-items", "update-item"])

    def test_dry_run_issues_no_mutating_command(self):
        result, calls = self.run_step("--dry-run")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.mutations(calls), [])
        self.assertIn("dry run: not executed", result.stdout)
        self.assertIn("put-item", result.stdout)

    def test_review_is_refused(self):
        result, calls = self.run_step("--review")
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(self.mutations(calls), [])


if __name__ == "__main__":
    unittest.main()


def ddb_item(pk, sk, **attrs):
    item = {"pk": {"S": pk}, "sk": {"S": sk}}
    for k, v in attrs.items():
        item[k] = {"N": str(v)} if isinstance(v, int) else {"SS": list(v)}
    return item


# Permission counts as the back-fill sees them: `observe` counted wrong (1 for 3 uses),
# `old` never counted (no `uses`), `idle` right.
TABLE = [
    ddb_item("PERM#observe", "META", uses=1),
    ddb_item("PERM#old", "META"),
    ddb_item("PERM#idle", "META", uses=0),
    ddb_item("ROLE#observers", "PERM#observe"),
    ddb_item("USER#u1", "PERM#observe"),
    ddb_item("ROUTE#POST /api/obs", "META", permissions=["observe", "authenticated"]),
    ddb_item("ROUTE#GET /api/old", "META", permissions=["old"]),
    # A grant of a permission that no longer exists counts for nothing.
    ddb_item("ROLE#observers", "PERM#ghost"),
]


class UseCountsTest(unittest.TestCase):
    """The `uses` back-fill (docs/design/authorization.md §5): `authz-uses`, also run by authz-bootstrap."""

    @classmethod
    def setUpClass(cls):
        sys.path.insert(0, str(DEPLOY.parent))
        import deploy  # noqa: E402
        cls.deploy = deploy

    run_step = BootstrapTest.run_step

    @staticmethod
    def updates(calls):
        return [c for c in calls if c[1] == "update-item" and "PERM#" in c[c.index("--key") + 1]]

    def test_permission_uses_counts_grants_and_requirements_but_not_authenticated(self):
        self.assertEqual(self.deploy.permission_uses(TABLE), {"observe": 3, "old": 1, "ghost": 1})

    def test_permission_uses_counts_defaults_and_exclusions(self):
        table = [
            ddb_item("DEFAULTS", "PERM#observer"),
            ddb_item("ROLE#admin", "EXCL#observer"),
            ddb_item("ROLE#admin", "EXCL#researcher"),
            ddb_item("ROLE#researcher", "PERM#researcher"),
            # Neither a default nor an exclusion: not counted.
            ddb_item("DEFAULTS", "META"),
            ddb_item("USER#u1", "EXCL#observer"),
        ]
        self.assertEqual(self.deploy.permission_uses(table), {"observer": 2, "researcher": 2})

    def test_authz_uses_scans_defaults_and_exclusions(self):
        table = [ddb_item("PERM#observer", "META", uses=0), ddb_item("DEFAULTS", "PERM#observer"),
                 ddb_item("ROLE#admin", "EXCL#observer")]
        result, calls = self.run_step(step="authz-uses", table=table)
        self.assertEqual(result.returncode, 0, result.stderr)
        uses_scan = [c for c in calls if c[1] == "scan"][1]
        values = json.loads(uses_scan[uses_scan.index("--expression-attribute-values") + 1])
        self.assertEqual(values[":defaults"], {"S": "DEFAULTS"})
        self.assertEqual(values[":excl"], {"S": "EXCL#"})
        [update] = self.updates(calls)
        self.assertEqual(json.loads(update[update.index("--expression-attribute-values") + 1]),
                         {":n": {"N": "2"}, ":before": {"N": "0"}})

    def test_fresh_bootstrap_items_carry_their_counts(self):
        admin_routes = ["GET /api/admin/a", "PUT /api/admin/b"]
        items = self.deploy.bootstrap_authz_items("2026-12-09T00:00:00.000Z", admin_routes)
        uses = {i["pk"]["S"]: int(i["uses"]["N"]) for i in items if i["pk"]["S"].startswith("PERM#")}
        self.assertEqual(uses, {
            "PERM#admin": 1 + len(admin_routes),
            "PERM#usage:read": 1 + len(self.deploy.BOOTSTRAP_USAGE_READ_ROUTES),
            # The researcher role's grant and the admin role's exclusion.
            "PERM#researcher": 2,
            "PERM#researchers:review": 1 + len(self.deploy.BOOTSTRAP_REVIEW_ROUTES),
            # The default grant, the admin role's exclusion, the equipment routes and the observer request routes.
            "PERM#observer": 2 + len(self.deploy.BOOTSTRAP_EQUIPMENT_ROUTES) + len(self.deploy.BOOTSTRAP_REQUESTS_OBSERVER_ROUTES)
            + len(self.deploy.BOOTSTRAP_RESPONSES_OBSERVER_ROUTES),
            # The researcher role's grant, the researcher request routes and the request owner's response routes.
            "PERM#requests:create": 1 + len(self.deploy.BOOTSTRAP_REQUESTS_ROUTES) + len(self.deploy.BOOTSTRAP_RESPONSES_RESEARCHER_ROUTES),
            # The admin role's grant (the request moderation routes require admin in the route map) and the
            # response removal route.
            "PERM#requests:moderate": 1 + len(self.deploy.BOOTSTRAP_RESPONSES_MODERATION_ROUTES),
            "PERM#inbox:manage": 1 + len(self.deploy.BOOTSTRAP_INBOX_ROUTES),
        })
        self.assertTrue(all("uses" not in i for i in items if not i["pk"]["S"].startswith("PERM#")))

    def test_authz_uses_corrects_each_wrong_count_conditionally(self):
        result, calls = self.run_step(step="authz-uses", table=TABLE)
        self.assertEqual(result.returncode, 0, result.stderr)
        scans = [c for c in calls if c[1] == "scan"]
        self.assertEqual(len(scans), 2)
        self.assertTrue(all("--consistent-read" in c for c in scans))
        # The permissions are read before their uses.
        self.assertEqual(scans[0][scans[0].index("--projection-expression") + 1], "pk, #uses")
        updates = {json.loads(c[c.index("--key") + 1])["pk"]["S"]: c for c in self.updates(calls)}
        self.assertEqual(set(updates), {"PERM#observe", "PERM#old"})
        observe = updates["PERM#observe"]
        self.assertEqual(observe[observe.index("--condition-expression") + 1], "attribute_exists(pk) AND #uses = :before")
        self.assertEqual(json.loads(observe[observe.index("--expression-attribute-values") + 1]),
                         {":n": {"N": "3"}, ":before": {"N": "1"}})
        old = updates["PERM#old"]
        self.assertEqual(old[old.index("--condition-expression") + 1], "attribute_exists(pk) AND attribute_not_exists(#uses)")
        self.assertEqual(json.loads(old[old.index("--expression-attribute-values") + 1]), {":n": {"N": "1"}})
        self.assertEqual(old[old.index("--update-expression") + 1], "SET #uses = :n")

    def test_a_count_changed_meanwhile_is_counted_again(self):
        result, calls = self.run_step(step="authz-uses", table=TABLE, conflict_once=["observe"])
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("changed meanwhile", result.stdout)
        self.assertEqual(len([c for c in calls if c[1] == "scan"]), 4, "both scans again")
        keys = [json.loads(c[c.index("--key") + 1])["pk"]["S"] for c in self.updates(calls)]
        self.assertEqual(keys.count("PERM#observe"), 2)

    def test_backfill_gives_up_if_counts_keep_changing(self):
        with self.assertRaises(self.deploy.DeployError):
            self.deploy.backfill_uses(lambda: {"observe": 1}, lambda: TABLE, lambda *_: False, attempts=3)

    def test_backfill_writes_nothing_when_every_count_is_right(self):
        writes = []
        self.deploy.backfill_uses(lambda: {"observe": 3, "old": 1, "idle": 0}, lambda: TABLE,
                                  lambda *a: writes.append(a) or True)
        self.assertEqual(writes, [])

    def test_dry_run_and_review_change_nothing(self):
        result, calls = self.run_step("--dry-run", step="authz-uses", table=TABLE)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.updates(calls), [])
        self.assertIn("dry run: not executed", result.stdout)
        result, calls = self.run_step("--review", step="authz-uses", table=TABLE)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(self.updates(calls), [])

    def test_bootstrap_ends_with_the_backfill(self):
        result, calls = self.run_step(table=TABLE)
        self.assertEqual(result.returncode, 0, result.stderr)
        ops = [c[1] for c in calls]
        self.assertLess(ops.index("transact-write-items"), ops.index("scan"))
        self.assertEqual(len(self.updates(calls)), 2)
