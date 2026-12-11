# SPDX-License-Identifier: Apache-2.0
"""Origin verification in the templates (docs/design/authorization.md §13; T-126): CloudFront sends
the header to the API origin, every function behind the HTTP API knows the accepted secrets, and the
value only ever comes from the SSM parameter (never a literal in a template)."""
import unittest
from pathlib import Path

from cfnlint.decode import cfn_yaml

ROOT = Path(__file__).resolve().parents[2]
API = cfn_yaml.load(str(ROOT / "infrastructure" / "api.yaml"))
HOSTING = cfn_yaml.load(str(ROOT / "infrastructure" / "hosting.yaml"))
REF = "{{resolve:ssm:/observatorygrid/origin-verify:"


def sub_text(value) -> str:
    assert isinstance(value, dict) and list(value) == ["Fn::Sub"], value
    return str(value["Fn::Sub"])


class ApiTemplate(unittest.TestCase):
    def api_functions(self) -> set[str]:
        out = set()
        for res in API["Resources"].values():
            if res["Type"] == "AWS::ApiGatewayV2::Integration":
                target = res["Properties"]["IntegrationUri"]["Fn::GetAtt"]
                out.add(str(target[0] if isinstance(target, list) else target.split(".")[0]))
        return out

    def test_every_function_behind_the_api_gets_the_secrets(self):
        functions = self.api_functions()
        self.assertGreaterEqual(len(functions), 11)
        for lid in functions:
            env = API["Resources"][lid]["Properties"]["Environment"]["Variables"]
            self.assertEqual(sub_text(env["ORIGIN_VERIFY"]), REF + "${OriginVerifyVersion}}}", lid)
            cond, then, other = env["ORIGIN_VERIFY_PREVIOUS"]["Fn::If"]
            self.assertEqual(cond, "HasPreviousOriginVerify", lid)
            self.assertEqual(sub_text(then), REF + "${OriginVerifyPreviousVersion}}}", lid)
            self.assertEqual(other, "", lid)

    def test_current_version_is_required(self):
        p = API["Parameters"]["OriginVerifyVersion"]
        self.assertNotIn("Default", p)
        self.assertEqual(p["AllowedPattern"], "^[1-9][0-9]*$")


class HostingTemplate(unittest.TestCase):
    def test_api_origin_sends_the_header_from_ssm(self):
        dist = next(r for r in HOSTING["Resources"].values() if r["Type"] == "AWS::CloudFront::Distribution")
        origins = dist["Properties"]["DistributionConfig"]["Origins"]
        api = next(o["Fn::If"][1] for o in origins if isinstance(o, dict) and "Fn::If" in o)
        self.assertEqual(api["Id"], "api")
        cond, headers, _ = api["OriginCustomHeaders"]["Fn::If"]
        self.assertEqual(cond, "HasOriginVerify")
        self.assertEqual(len(headers), 1)
        self.assertEqual(headers[0]["HeaderName"], "x-og-origin-verify")
        self.assertEqual(sub_text(headers[0]["HeaderValue"]), REF + "${OriginVerifyVersion}}}")


if __name__ == "__main__":
    unittest.main()
