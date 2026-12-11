# SPDX-License-Identifier: Apache-2.0
"""local-infra/generate.py: everything in api.yaml reaches the generated output. Needs no Docker."""
import importlib.util
import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("og_local_generate", ROOT / "local-infra" / "generate.py")
gen = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gen)

API = gen.load_template(gen.API_TEMPLATE)
RES = API["Resources"]


def of_type(rtype):
    return {k: v for k, v in RES.items() if v["Type"] == rtype}


class GeneratedOutput(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        with tempfile.TemporaryDirectory() as tmp:
            files = gen.generate(Path(tmp))
        cls.template = json.loads(files["template.yaml"])["Resources"]
        cls.tables = json.loads(files["tables.json"])
        cls.env = json.loads(files["env.json"])
        cls.csp = json.loads(files["csp.json"])
        cls.proxy = json.loads(files["proxy.json"])

    def test_every_function_is_translated(self):
        functions = of_type("AWS::Lambda::Function")
        self.assertTrue(functions)
        for lid, fn in functions.items():
            p = fn["Properties"]
            out = self.template[lid]
            self.assertEqual(out["Type"], "AWS::Serverless::Function", lid)
            self.assertTrue(out["Properties"]["CodeUri"].endswith(p["Code"].rsplit("/", 1)[-1]), lid)
            for key in ("Handler", "Runtime", "MemorySize", "Timeout"):
                self.assertEqual(out["Properties"][key], p[key], f"{lid}.{key}")
            self.assertEqual(len(out["Properties"]["Architectures"]), 1, lid)

    def test_every_environment_variable_is_present(self):
        for lid, fn in of_type("AWS::Lambda::Function").items():
            names = set(fn["Properties"].get("Environment", {}).get("Variables", {}))
            declared = set(self.template[lid]["Properties"]["Environment"]["Variables"])
            self.assertLessEqual(names, declared, lid)  # SAM only overrides variables the template declares
            self.assertLessEqual(names, set(self.env[lid]), lid)
            for value in self.env[lid].values():
                self.assertIsInstance(value, str)
                self.assertNotIn("!", value)

    def test_environment_values_are_local(self):
        for lid, env in self.env.items():
            self.assertEqual(env["AWS_ACCESS_KEY_ID"], "local", lid)
            self.assertEqual(env["AWS_ENDPOINT_URL_KMS"], "http://local-kms:8080", lid)
            self.assertTrue(all(v.startswith("http://") for k, v in env.items() if k.startswith("AWS_ENDPOINT_URL_")), lid)
            if "SITE_ORIGIN" in env:
                self.assertEqual(env["SITE_ORIGIN"], "http://localhost:5173", lid)
        auth = self.env["AuthFunction"]
        self.assertEqual(auth["JWE_KEY_ID"], "alias/observatorygrid-jwe")
        self.assertEqual(auth["DATA_KEY_ID"], "alias/observatorygrid-api-data")
        self.assertEqual(auth["AUTH_TABLE"], "og-local-AuthTable")
        names = json.loads(self.env["UsageReadFunction"]["FUNCTION_NAMES"])
        self.assertEqual(names["auth"], "AuthFunction")
        self.assertEqual(names["researcher"], "ResearcherFunction")

    def test_every_route_with_its_authorization(self):
        routes = of_type("AWS::ApiGatewayV2::Route")
        self.assertGreater(len(routes), 20)
        seen = set()
        for lid, route in routes.items():
            p = route["Properties"]
            method, path = p["RouteKey"].split(" ", 1)
            integration = json.dumps(p["Target"]).split("${")[1].split("}")[0]
            function = RES[integration]["Properties"]["IntegrationUri"]["Fn::GetAtt"][0]
            event = self.template[function]["Properties"]["Events"][lid]["Properties"]
            self.assertEqual((event["Method"], event["Path"]), (method, path), lid)
            if p.get("AuthorizationType") == "CUSTOM":
                self.assertEqual(event["Auth"], {"Authorizer": "jwe"}, f"{lid} must stay protected")
            else:
                self.assertNotIn("Auth", event, f"{lid} must stay public")
            seen.add(p["RouteKey"])
        self.assertEqual(len(seen), len(routes))
        self.assertTrue(any(r["Properties"].get("AuthorizationType") == "CUSTOM" for r in routes.values()))
        self.assertTrue(any("AuthorizationType" not in r["Properties"] for r in routes.values()))

    def test_authorizer(self):
        auth = self.template["HttpApi"]["Properties"]["Auth"]["Authorizers"]["jwe"]
        src = of_type("AWS::ApiGatewayV2::Authorizer")["JweAuthorizer"]["Properties"]
        self.assertEqual(src["AuthorizerType"], "REQUEST")
        self.assertTrue(auth["EnableSimpleResponses"])
        self.assertEqual(auth["AuthorizerPayloadFormatVersion"], "2.0")
        self.assertEqual(auth["Identity"], {"Headers": ["Authorization"]})
        self.assertEqual(auth["FunctionArn"], {"Fn::GetAtt": ["AuthorizerFunction", "Arn"]})

    def test_every_table_and_gsi(self):
        tables = of_type("AWS::DynamoDB::Table")
        self.assertEqual(len(self.tables), len(tables))
        for lid, table in tables.items():
            out = self.tables[f"og-local-{lid}"]
            p = table["Properties"]
            self.assertEqual([k["name"] for k in out["keys"]], [k["AttributeName"] for k in p["KeySchema"]], lid)
            self.assertEqual({g["name"] for g in out["gsis"]}, {g["IndexName"] for g in p.get("GlobalSecondaryIndexes", [])}, lid)
            for g in p.get("GlobalSecondaryIndexes", []):
                got = next(x for x in out["gsis"] if x["name"] == g["IndexName"])
                self.assertEqual([k["name"] for k in got["keys"]], [k["AttributeName"] for k in g["KeySchema"]])
                self.assertEqual(got["projection"], g["Projection"]["ProjectionType"])
                self.assertEqual(got["nonKeyAttributes"], g["Projection"].get("NonKeyAttributes", []))
            ttl = p.get("TimeToLiveSpecification")
            self.assertEqual(out["ttlAttribute"], ttl["AttributeName"] if ttl else None, lid)
        self.assertIn("by-perm", {g["name"] for g in self.tables["og-local-AuthzTable"]["gsis"]})

    def test_origin_header_is_local(self):
        # The Vite proxy adds CloudFront's origin header (hosting.yaml) with the value the local
        # functions accept; the SSM dynamic reference never reaches the local environment.
        self.assertEqual(self.proxy, {"headers": {"x-og-origin-verify": gen.LOCAL_ORIGIN_VERIFY}})
        self.assertGreaterEqual(len(gen.LOCAL_ORIGIN_VERIFY), 32)
        checked = 0
        for lid, env in self.env.items():
            if "ORIGIN_VERIFY" in env:
                checked += 1
                self.assertEqual(env["ORIGIN_VERIFY"], gen.LOCAL_ORIGIN_VERIFY, lid)
                self.assertEqual(env["ORIGIN_VERIFY_PREVIOUS"], "", lid)
        self.assertGreater(checked, 0)
        for env in self.env.values():
            for value in env.values():
                self.assertNotIn("{{resolve:", value)

    def test_csp_comes_from_hosting_yaml(self):
        csp = self.csp["headers"]["Content-Security-Policy"]
        self.assertIn("default-src 'self'", csp)
        self.assertNotIn("\n", csp)
        self.assertEqual(self.csp["headers"]["X-Frame-Options"], "DENY")


class UnsupportedInput(unittest.TestCase):
    def generate_with(self, mutate):
        real = gen.load_template
        mutated = real(gen.API_TEMPLATE)
        mutate(mutated["Resources"])
        with mock.patch.object(gen, "load_template", side_effect=lambda p: mutated if p == gen.API_TEMPLATE else real(p)):
            return gen.generate(Path(tempfile.gettempdir()))

    def test_unknown_resource_type_fails_naming_it(self):
        with self.assertRaisesRegex(gen.GenerateError, "MysteryQueue.*AWS::SQS::Queue"):
            self.generate_with(lambda r: r.update({"MysteryQueue": {"Type": "AWS::SQS::Queue", "Properties": {}}}))

    def test_unknown_function_property_fails(self):
        with self.assertRaisesRegex(gen.GenerateError, "AuthFunction.*Layers"):
            self.generate_with(lambda r: r["AuthFunction"]["Properties"].update({"Layers": ["x"]}))

    def test_unknown_import_fails(self):
        def mutate(r):
            r["AuthFunction"]["Properties"]["Environment"]["Variables"]["X"] = {"Fn::ImportValue": "nope"}
        with self.assertRaisesRegex(gen.GenerateError, "AuthFunction.*nope"):
            self.generate_with(mutate)

    def test_unsupported_authorization_type_fails(self):
        with self.assertRaisesRegex(gen.GenerateError, "ProvidersRoute.*JWT"):
            self.generate_with(lambda r: r["ProvidersRoute"]["Properties"].update({"AuthorizationType": "JWT"}))


if __name__ == "__main__":
    unittest.main()
