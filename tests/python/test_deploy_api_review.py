# SPDX-License-Identifier: Apache-2.0
"""`deploy.py api --review` / `--dry-run` print what the human checks in the change set,
and the README lists the same resources (CLAUDE.md rule 6). Nothing here runs a command."""
import contextlib
import importlib.util
import io
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("deploy", ROOT / "infrastructure" / "deploy.py")
deploy = importlib.util.module_from_spec(spec)
spec.loader.exec_module(deploy)

NEW_RESOURCES = ["ObservationsBucket", "ObservationsBucketPolicy", "ObservationsKey",
                 "alias/observatorygrid-observations", "ResponsesTable", "ResponsesRole",
                 "ObservationInspectRole", "ResponsesSweepRole", "ResponsesFunction",
                 "ObservationInspectFunction", "ResponsesSweepFunction", "ResponsesSweepSchedule",
                 "ResponsesStartAnalysis"]


class ApiReviewChecks(unittest.TestCase):
    def run_api(self, *flags: str) -> tuple[str, list[list[str]]]:
        args = deploy.parse_args(["api", *flags])
        deployer = deploy.Deployer(args)
        calls: list[list[str]] = []
        deployer.run = lambda cmd, mutating=True: calls.append(cmd)
        deployer.output = lambda step, key, region=deploy.REGION, required=True: "<bucket>"
        # No AWS lookups: the origin secret's version and the stacks' parameters are stubbed.
        deployer.query = lambda cmd: None
        deployer.origin_verify_version = lambda: "3"
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            deployer.step_api()
        return out.getvalue(), calls

    def test_review_and_dry_run_print_the_checks(self):
        for flag in ("--review", "--dry-run"):
            text, calls = self.run_api(flag)
            self.assertIn("Before executing observatorygrid-api", text, flag)
            for check in deploy.API_REVIEW_CHECKS:
                self.assertIn(check, text, flag)
            self.assertEqual(calls[-1][:3], ["aws", "cloudformation", "deploy"])

    def test_a_real_deploy_prints_no_checklist(self):
        text, _ = self.run_api()
        self.assertNotIn("Before executing", text)

    def test_checks_and_readme_name_every_new_resource(self):
        checks = "\n".join(deploy.API_REVIEW_CHECKS)
        readme = (ROOT / "infrastructure" / "README.md").read_text()
        template = (ROOT / "infrastructure" / "api.yaml").read_text()
        for name in NEW_RESOURCES:
            self.assertIn(name, checks, name)
            self.assertIn(name, readme, name)
            self.assertIn(name, template, name)


if __name__ == "__main__":
    unittest.main()
