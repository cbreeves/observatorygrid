# SPDX-License-Identifier: Apache-2.0
"""local-infra/seed.py: what it plans to write (its --dry-run), without Docker or the AWS SDK."""
import importlib.util
import json
import os
import re
import subprocess
import sys
import tempfile
import unittest
from datetime import timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SEED = ROOT / "local-infra" / "seed.py"


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


seed = load("og_local_seed", SEED)
gen = load("og_local_generate_for_seed", ROOT / "local-infra" / "generate.py")
deploy = seed.deploy
AT = "2026-12-09T00:00:00.000Z"


def generated_dir(tmp: Path) -> Path:
    for name, content in gen.generate(tmp).items():
        (tmp / name).write_text(content)
    return tmp


class Plan(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.gen_dir = generated_dir(Path(cls.tmp.name))
        cls.generated = seed.read_generated(cls.gen_dir)
        cls.admin_routes = deploy.api_route_keys("/api/admin/")
        cls.plan = seed.build_plan(cls.generated, seed.declared_flags(), True, cls.admin_routes, AT)

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    def key(self, item):
        return (item["pk"]["S"], item["sk"]["S"])

    def test_tables_are_the_generated_ones(self):
        self.assertEqual(self.plan["tables"], self.generated["tables"])
        api = (ROOT / "infrastructure" / "api.yaml").read_text()
        self.assertEqual(len(self.plan["tables"]), api.count("Type: AWS::DynamoDB::Table"))

    def test_authz_seeds_are_deploy_bootstrap_plus_the_reviewer_role(self):
        bootstrap = deploy.bootstrap_authz_items(AT, self.admin_routes, actor=seed.SEED_ACTOR)
        planned = [w["item"] for w in self.plan["authz"]]
        # The same items AWS gets, in the same order; only the use counts differ, by the extra grant.
        def without_uses(items):
            return [{k: v for k, v in i.items() if k != "uses"} for i in items]
        self.assertEqual(without_uses(planned[:len(bootstrap)]), without_uses(bootstrap))
        extra = {self.key(i) for i in planned[len(bootstrap):]}
        self.assertEqual(extra, {("ROLE#reviewer", "PERM#researchers:review")})
        uses = {self.key(i)[0]: int(i["uses"]["N"]) for i in planned if self.key(i)[0].startswith("PERM#")}
        aws_uses = {self.key(i)[0]: int(i["uses"]["N"]) for i in bootstrap if self.key(i)[0].startswith("PERM#")}
        self.assertEqual(uses, {**aws_uses, "PERM#researchers:review": aws_uses["PERM#researchers:review"] + 1})
        self.assertEqual(uses, {f"PERM#{p}": n for p, n in deploy.permission_uses(planned).items()
                                if f"PERM#{p}" in uses})
        keys = [self.key(i) for i in planned]
        self.assertEqual(len(keys), len(set(keys)), "no item twice")
        # The bootstrap's own data: every permission, grant and route requirement is there.
        for perm in deploy.BOOTSTRAP_PERMISSIONS:
            self.assertIn((f"PERM#{perm}", "META"), keys)
        for route, perm in deploy.bootstrap_route_requirements(self.admin_routes).items():
            item = next(i for i in planned if self.key(i) == (f"ROUTE#{route}", "META"))
            self.assertEqual(item["permissions"], {"SS": [perm]})

    def test_groups_include_every_role_users_get(self):
        self.assertEqual(set(self.plan["groups"]), set(deploy.BOOTSTRAP_GROUPS) | {"reviewer"})
        for u in self.plan["users"]:
            self.assertTrue(set(u["groups"]) <= set(self.plan["groups"]), u["email"])

    def test_every_dynamodb_write_is_put_if_absent(self):
        for w in self.plan["authz"] + self.plan["flags"]:
            self.assertEqual(w["condition"], "attribute_not_exists(pk)")
            self.assertEqual(w["table"], "og-local-AuthzTable")

    def test_flags_on_for_everyone_by_default(self):
        flags = {self.key(w["item"])[0]: w["item"] for w in self.plan["flags"]}
        self.assertEqual(set(flags), {f"FLAG#{f}" for f in seed.declared_flags()})
        for item in flags.values():
            self.assertEqual(item["state"], {"S": "everyone"})

    def test_flags_off_writes_no_flag_state(self):
        plan = seed.build_plan(self.generated, seed.declared_flags(), False, self.admin_routes, AT)
        self.assertEqual(plan["flags"], [])
        self.assertEqual(plan["authz"], self.plan["authz"])

    def test_declared_flags_match_the_registry(self):
        registry = (ROOT / "api" / "src" / "lib" / "flags.ts").read_text()
        block = registry[registry.index("export const FLAGS = {"):registry.index("} as const satisfies")]
        names = re.findall(r"^  '?([a-z][a-z0-9-]*)'?: \{", block, re.M)
        self.assertEqual(sorted(names), seed.declared_flags())
        self.assertTrue(names)

    def test_users_as_in_design_section_6(self):
        users = {u["key"]: u for u in self.plan["users"]}
        self.assertEqual(set(users), {"admin", "reviewer", "researcher", "applicant", "user"})
        for u in users.values():
            self.assertTrue(u["email"].endswith("@observatorygrid.test"), "reserved .test domain only")
            self.assertEqual(u["password"], "Local-dev-1!")
        self.assertEqual(users["admin"]["groups"], ["admin"])
        self.assertTrue(users["admin"]["mfa"])
        self.assertEqual(users["researcher"]["groups"], ["researcher"])
        self.assertEqual(users["researcher"]["application"], "approved")
        self.assertEqual(users["applicant"]["application"], "pending")
        self.assertEqual(users["applicant"]["groups"], [])
        self.assertEqual(users["user"]["groups"], [])
        self.assertIsNone(users["user"]["application"])

    def test_password_meets_the_user_pool_policy(self):
        policy = seed.USER_POOL["Policies"]["PasswordPolicy"]
        identity = (ROOT / "infrastructure" / "identity.yaml").read_text()
        self.assertIn(f"MinimumLength: {policy['MinimumLength']}", identity)
        pw = seed.PASSWORD
        self.assertGreaterEqual(len(pw), policy["MinimumLength"])
        self.assertTrue(re.search(r"[a-z]", pw) and re.search(r"[A-Z]", pw) and re.search(r"[0-9]", pw))

    def test_profiles_are_written_as_the_sign_in_does(self):
        profiles_ts = (ROOT / "api" / "src" / "lib" / "profiles.ts").read_text()
        for u in self.plan["users"]:
            p = u["profile"]
            self.assertEqual(p["Key"], {"sub": {"S": f"<sub of {u['email']}>"}})
            values = p["ExpressionAttributeValues"]
            self.assertEqual(values[":provider"], {"S": "Cognito"})
            self.assertEqual(values[":mfa"], {"BOOL": u["mfa"]})
            # Every assignment the auth function makes at sign-in, except lastSignInAt.
            for assignment in p["UpdateExpression"][4:].split(", "):
                self.assertIn(assignment, profiles_ts)
            self.assertIn("if_not_exists(givenName", p["UpdateExpression"], "rerunning keeps edited names")

    def test_application_items_follow_the_api_layout(self):
        users = {u["key"]: u for u in self.plan["users"]}
        pending = users["applicant"]["applications"]
        self.assertEqual([i["sk"]["S"].split("#")[0] for i in pending], ["OPEN", "APP"])
        open_item, app = pending
        self.assertEqual(open_item["applicationSk"], app["sk"])
        self.assertRegex(app["sk"]["S"], r"^APP#[^#]+#[^#]+$")
        self.assertEqual(app["status"], {"S": "pending"})
        self.assertEqual(app["statusKey"], {"S": "pending"})
        self.assertEqual(app["noticeVersion"], {"S": self.generated["env"]["ResearcherFunction"]["RESEARCHER_NOTICE_VERSION"]})
        approved = users["researcher"]["applications"]
        self.assertEqual(len(approved), 2)
        app, decision = approved
        self.assertEqual(app["status"], {"S": "approved"})
        self.assertIn("decidedAt", app)
        self.assertEqual(decision["sk"]["S"], f"{app['sk']['S']}#D#{AT}")
        self.assertEqual(decision["decision"], {"S": "approve"})
        self.assertEqual(decision["reviewerSub"], {"S": "<sub of reviewer@observatorygrid.test>"})
        self.assertFalse(any(i["sk"]["S"] == "OPEN" for i in approved))
        self.assertEqual({i["pk"]["S"] for i in pending}, {"USER#<sub of applicant@observatorygrid.test>"})
        self.assertEqual({i["pk"]["S"] for i in approved}, {"USER#<sub of researcher@observatorygrid.test>"})

    def test_application_form_passes_the_api_rules(self):
        f = seed.APPLICATION_FORM
        self.assertTrue(100 <= len(f["nearTermGoals"]) <= 1500)
        self.assertTrue(0 < len(f["longTermGoals"]) <= 1500)
        self.assertLessEqual(len(f["institution"]), 150)
        self.assertLessEqual(len(f["links"]), 3)
        rules = (ROOT / "api" / "src" / "lib" / "researcher-application.ts").read_text()
        for key in (f["institutionKind"], f["position"], *f["researchAreas"], *f["observationKinds"]):
            self.assertRegex(rules, rf"\n  {key}: '", key)
        self.assertIn(f" {f['country']} ", rules)

    def test_plan_is_deterministic(self):
        again = seed.build_plan(seed.read_generated(self.gen_dir), seed.declared_flags(), True, self.admin_routes, AT)
        self.assertEqual(again, self.plan)

    def test_kms_ses_and_api_come_from_the_generated_environment(self):
        env = seed.common_env(self.generated["env"])
        self.assertEqual(set(self.plan["kms"]), {env["JWE_KEY_ID"], env["DATA_KEY_ID"]})
        self.assertEqual(self.plan["kms"][env["JWE_KEY_ID"]]["KeySpec"], "RSA_2048")
        self.assertEqual(self.plan["ses"]["configurationSet"], env["EMAIL_CONFIGURATION_SET"])
        self.assertEqual(self.plan["ses"]["identity"], "observatorygrid.test")
        self.assertEqual({r["routeKey"] for r in self.plan["api"]["routes"]},
                         set(re.findall(r"^\s*RouteKey:\s*(.+?)\s*$", (ROOT / "infrastructure" / "api.yaml").read_text(), re.M)))


class EnvUpdates(unittest.TestCase):
    def test_ids_jwks_and_key_arns_are_filled_in_and_stay_local(self):
        guard = seed.guard
        with tempfile.TemporaryDirectory() as tmp:
            generated = seed.read_generated(generated_dir(Path(tmp)))
            env = generated["env"]
            jwe_alias = env["AuthFunction"]["JWE_KEY_ID"]
            ids = {"userPoolId": "us-east-1_abc", "clientId": "cid", "secretArn": "arn:aws:secretsmanager:us-east-1:1:secret:x",
                   "apiId": "api1", "keyArns": {jwe_alias: "arn:aws:kms:us-east-1:111122223333:key/k1"}}
            out = seed.env_updates(env, ids)
            self.assertEqual(set(out), set(env))
            for fn, v in out.items():
                if "USER_POOL_ID" in v:
                    self.assertEqual(v["USER_POOL_ID"], "us-east-1_abc")
                    self.assertEqual(v["COGNITO_JWKS_URI"], "http://moto-shim:5001/us-east-1_abc/.well-known/jwks.json", fn)
                if "API_ID" in v:
                    self.assertEqual(v["API_ID"], "api1")
                if "JWE_KEY_ID" in v:
                    self.assertEqual(v["JWE_KEY_ID"], "arn:aws:kms:us-east-1:111122223333:key/k1")
            self.assertEqual(out["AuthFunction"]["USER_POOL_CLIENT_SECRET_ARN"], ids["secretArn"])
            path = Path(tmp) / "env.json"
            path.write_text(json.dumps(out))
            self.assertEqual(guard.check_env_json(str(path)), [])


class Helpers(unittest.TestCase):
    def test_totp_rfc6238_vector(self):
        # RFC 6238 appendix B, SHA-1, T=59: 94287082 (the last six digits).
        self.assertEqual(seed.totp("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ", at=59), "287082")

    def test_secret_hash_is_cognitos_formula(self):
        import base64, hashlib, hmac  # noqa: E401
        # Base64(HMAC-SHA256(clientSecret, username + clientId)), as api/src/lib/cognito.ts computes it.
        expected = base64.b64encode(hmac.new(b"secret", b"user@x.test" + b"client", hashlib.sha256).digest()).decode()
        self.assertEqual(seed.secret_hash("secret", "user@x.test", "client"), expected)


class CommandLine(unittest.TestCase):
    def run_seed(self, *args, env=None):
        return subprocess.run([sys.executable, "-I", str(SEED), *args], capture_output=True, text=True,
                              env=env if env is not None else {"PATH": os.environ["PATH"]})

    def test_dry_run_prints_the_plan_without_the_sdk(self):
        with tempfile.TemporaryDirectory() as tmp:
            generated_dir(Path(tmp))
            out = self.run_seed("--dry-run", "--gen", tmp)
            self.assertEqual(out.returncode, 0, out.stderr)
            plan = json.loads(out.stdout)
            self.assertEqual(len(plan["users"]), 5)
            self.assertTrue(plan["flags"])
            off = json.loads(self.run_seed("--dry-run", "--flags", "off", "--gen", tmp).stdout)
            self.assertEqual(off["flags"], [])

    def test_real_run_refuses_outside_the_local_environment(self):
        with tempfile.TemporaryDirectory() as tmp:
            generated_dir(Path(tmp))
            out = self.run_seed("--gen", tmp, env={"PATH": os.environ["PATH"], "AWS_PROFILE": "prod"})
            self.assertEqual(out.returncode, 1)
            self.assertIn("refusing", out.stderr)
            self.assertIn("AWS_PROFILE", out.stderr)

    def test_missing_generated_files_are_an_error(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = self.run_seed("--dry-run", "--gen", tmp)
            self.assertEqual(out.returncode, 1)
            self.assertIn("generate.py", out.stderr)


class SyntheticMetrics(unittest.TestCase):
    END = seed.datetime(2026, 12, 9, 12, 0, tzinfo=seed.timezone.utc)

    def test_deterministic_and_well_formed(self):
        a = seed.synthetic_metrics(["AuthFunction", "ProfileFunction"], self.END, days=1)
        self.assertEqual(a, seed.synthetic_metrics(["ProfileFunction", "AuthFunction"], self.END, days=1))
        self.assertEqual({m["MetricName"] for m in a}, {"Invocations", "Duration", "Errors"})
        for m in a:
            self.assertIn(m["Dimensions"][0]["Value"], ("AuthFunction", "ProfileFunction"))
            self.assertLessEqual(m["Timestamp"], self.END)
            self.assertGreater(m["Timestamp"], self.END - timedelta(days=1, minutes=1))
        inv = [m for m in a if m["MetricName"] == "Invocations"]
        self.assertTrue(inv)
        self.assertTrue(all(m["Value"] >= 1 for m in inv))
        errors = {(m["Dimensions"][0]["Value"], m["Timestamp"]): m["Value"] for m in a if m["MetricName"] == "Errors"}
        calls = {(m["Dimensions"][0]["Value"], m["Timestamp"]): m["Value"] for m in inv}
        self.assertTrue(all(errors[k] <= calls[k] for k in calls), "no more errors than invocations")
        for m in (m for m in a if m["MetricName"] == "Duration"):
            s = m["StatisticValues"]
            self.assertLessEqual(s["Minimum"], s["Maximum"])
            self.assertGreater(s["SampleCount"], 0)

    def test_seven_days_cover_the_window(self):
        data = seed.synthetic_metrics(["AuthorizerFunction"], self.END)
        stamps = [m["Timestamp"] for m in data if m["MetricName"] == "Invocations"]
        self.assertGreater(self.END - min(stamps), timedelta(days=6, hours=23))

    def test_functions_come_from_the_generated_environment(self):
        with tempfile.TemporaryDirectory() as tmp:
            generated = seed.read_generated(generated_dir(Path(tmp)))
        names = seed.metric_functions(generated["env"])
        self.assertIn("UsageReadFunction", names)
        self.assertIn("AuthFunction", names)

    def test_dry_run_metrics_needs_no_network(self):
        with tempfile.TemporaryDirectory() as tmp:
            generated_dir(Path(tmp))
            out = subprocess.run([sys.executable, str(SEED), "--dry-run", "--metrics", "--gen", tmp], capture_output=True, text=True)
        self.assertEqual(out.returncode, 0, out.stderr)
        self.assertIn("synthetic metric data points", out.stdout)


if __name__ == "__main__":
    unittest.main()
