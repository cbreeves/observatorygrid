# SPDX-License-Identifier: Apache-2.0
"""The origin secret's deploy steps (docs/design/authorization.md §13; T-126): the api and hosting
steps pass only versions that keep CloudFront and the API in agreement, so a rotation never refuses
real requests, and the origin-secret step never puts the value on a command line. Nothing here runs
a command or talks to AWS: every lookup and command is stubbed."""
import contextlib
import importlib.util
import io
import json
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("deploy", ROOT / "infrastructure" / "deploy.py")
deploy = importlib.util.module_from_spec(spec)
spec.loader.exec_module(deploy)


class Fake:
    """A Deployer with stubbed lookups. `stacks` maps (step, parameter) to the stack's value."""

    def __init__(self, steps: list[str], latest: str | None, stacks: dict, flags: tuple[str, ...] = ()):
        args = deploy.parse_args([*steps, *flags])
        self.d = deploy.Deployer(args)
        self.calls: list[list[str]] = []
        self.files: list[dict] = []

        def run(cmd, mutating=True):
            self.calls.append(cmd)
            for part in cmd:
                if part.startswith("file://") and Path(part[len("file://"):]).exists():
                    self.files.append(json.loads(Path(part[len("file://"):]).read_text()))

        self.d.run = run
        self.d.query = lambda cmd: None
        self.d.origin_verify_version = lambda: latest
        self.d.stack_parameter = lambda step, key, region=deploy.REGION: stacks.get((step, key))
        self.d.output = lambda step, key, region=deploy.REGION, required=True: (
            "abc.execute-api.example" if key == "ApiOriginDomainName" and ("api", "exists") in stacks
            else None if key == "ApiOriginDomainName" else "<value>")
        self.d.zone_id = lambda: "Z123"

    def step(self, name: str) -> str:
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            getattr(self.d, "step_" + name.replace("-", "_"))()
        return out.getvalue()

    def params(self) -> list[str]:
        cmd = self.calls[-1]
        return cmd[cmd.index("--parameter-overrides") + 1:cmd.index("--tags")]


class Versions(unittest.TestCase):
    def test_api_accepts_latest_and_the_version_cloudfront_sends(self):
        self.assertEqual(deploy.api_origin_versions("4", "3", True), ("4", "3"))
        self.assertEqual(deploy.api_origin_versions("4", "4", True), ("4", ""))

    def test_api_refuses_while_cloudfront_routes_the_api_without_the_header(self):
        with self.assertRaises(deploy.DeployError):
            deploy.api_origin_versions("1", None, True)
        # A fresh environment (CloudFront does not route /api/* yet) is fine.
        self.assertEqual(deploy.api_origin_versions("1", None, False), ("1", ""))

    def test_hosting_sends_only_a_version_the_api_accepts(self):
        self.assertEqual(deploy.hosting_origin_version("4", {"4", "3"}), "4")
        with self.assertRaises(deploy.DeployError):
            deploy.hosting_origin_version("4", {"3"})
        # An API from before origin verification ignores the header.
        self.assertEqual(deploy.hosting_origin_version("1", None), "1")


class Steps(unittest.TestCase):
    API_ROUTED = {("hosting", "ApiOriginDomainName"): "abc.execute-api.example", ("api", "exists"): "1"}

    def test_rotation_order_keeps_both_sides_in_agreement(self):
        # origin-rotate after origin-secret wrote version 4; both stacks were on 3.
        stacks = {**self.API_ROUTED, ("hosting", "OriginVerifyVersion"): "3", ("api", "OriginVerifyVersion"): "3"}
        f = Fake(["api"], "4", stacks)
        f.step("api")
        self.assertIn("OriginVerifyVersion=4", f.params())
        self.assertIn("OriginVerifyPreviousVersion=3", f.params())
        # Hosting before that api step would have been refused.
        with self.assertRaises(deploy.DeployError):
            Fake(["hosting"], "4", stacks).step("hosting")
        stacks[("api", "OriginVerifyVersion")], stacks[("api", "OriginVerifyPreviousVersion")] = "4", "3"
        f = Fake(["hosting"], "4", stacks)
        f.step("hosting")
        self.assertIn("OriginVerifyVersion=4", f.params())
        stacks[("hosting", "OriginVerifyVersion")] = "4"
        f = Fake(["api"], "4", stacks)
        f.step("api")
        self.assertIn("OriginVerifyPreviousVersion=", f.params())  # rotated out: cleared

    def test_first_rollout_is_hosting_then_api(self):
        f = Fake(["hosting"], "1", dict(self.API_ROUTED))
        f.step("hosting")
        self.assertIn("OriginVerifyVersion=1", f.params())
        with self.assertRaises(deploy.DeployError):
            Fake(["api"], "1", dict(self.API_ROUTED)).step("api")

    def test_missing_parameter_is_an_error(self):
        with self.assertRaises(deploy.DeployError):
            Fake(["api"], None, dict(self.API_ROUTED)).step("api")

    def test_origin_secret_writes_from_a_file_never_the_command_line(self):
        f = Fake(["origin-secret"], "1", {})
        out = f.step("origin-secret")
        cmd = f.calls[-1]
        self.assertEqual(cmd[:3], ["aws", "ssm", "put-parameter"])
        self.assertEqual(len(f.files), 1)
        written = f.files[0]
        self.assertEqual(written["Name"], deploy.ORIGIN_PARAMETER)
        self.assertEqual(written["Type"], "String")
        self.assertGreaterEqual(len(written["Value"]), 64)
        self.assertNotIn(written["Value"], " ".join(cmd))
        self.assertNotIn(written["Value"], out)
        # The temporary file is gone afterwards.
        path = Path(next(p for p in cmd if p.startswith("file://"))[len("file://"):])
        self.assertFalse(path.exists())

    def test_origin_secret_dry_run_writes_nothing(self):
        f = Fake(["origin-secret"], "1", {}, ("--dry-run",))
        f.step("origin-secret")
        self.assertEqual(f.files, [])

    def test_rotate_group(self):
        self.assertEqual(deploy.GROUPS["origin-rotate"], ["origin-secret", "api", "hosting", "api"])


if __name__ == "__main__":
    unittest.main()
