# SPDX-License-Identifier: Apache-2.0
"""`deploy.py analysis` and `analysis-image` (docs/design/frame-analysis.md §6; CLAUDE.md rules 2
and 6): what they run, in which modes, and that the README describes the same. Every AWS and
Docker command is captured, never run."""
import contextlib
import importlib.util
import io
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("deploy", ROOT / "infrastructure" / "deploy.py")
deploy = importlib.util.module_from_spec(spec)
spec.loader.exec_module(deploy)

SHA = "0123456789abcdef0123456789abcdef01234567"
URI = "111122223333.dkr.ecr.us-east-2.amazonaws.com/observatorygrid-analysis"


class Harness:
    def __init__(self, *argv: str, pushed: bool = False, outputs: dict | None = None):
        self.deployer = deploy.Deployer(deploy.parse_args(list(argv)))
        self.calls: list[list[str]] = []
        self.queries: list[list[str]] = []
        self.outputs = outputs if outputs is not None else {("analysis", "RepositoryUri"): URI}
        self.deployer.run = lambda cmd, mutating=True: self.calls.append(cmd)
        self.deployer.output = self.output
        self.deployer.query = self.query
        self.deployer.docker_login = lambda registry: self.calls.append(["docker-login", registry])
        self.pushed = pushed

    def output(self, step, key, region=deploy.REGION, required=True):
        value = self.outputs.get((step, key))
        if value is None and required:
            return f"<{step}.{key}>"
        return value

    def query(self, cmd):
        self.queries.append(cmd)
        if cmd[1:3] == ["ec2", "describe-managed-prefix-lists"]:
            return "pl-0123abcd"
        if cmd[1:3] == ["ecr", "describe-images"]:
            return "sha256:abc" if self.pushed else None
        # The api step's origin secret lookups (T-126): version 1, and no hosting stack parameters.
        if cmd[1:3] == ["ssm", "describe-parameters"]:
            return "1"
        if cmd[1:3] == ["cloudformation", "describe-stacks"] and "Parameters" in cmd[cmd.index("--query") + 1]:
            return None
        raise AssertionError(f"unexpected query {cmd}")

    def step(self, name: str, dirty: str = "") -> str:
        out = io.StringIO()
        status = mock.Mock(stdout=dirty)
        with contextlib.redirect_stdout(out), \
                mock.patch.object(deploy, "git_head", return_value=SHA), \
                mock.patch.object(deploy.shutil, "which", return_value="/usr/bin/docker"), \
                mock.patch.object(deploy.subprocess, "run", return_value=status):
            getattr(self.deployer, "step_" + name.replace("-", "_"))()
        return out.getvalue()

    def params(self) -> list[str]:
        (cmd,) = [c for c in self.calls if c[:3] == ["aws", "cloudformation", "deploy"]]
        return cmd[cmd.index("--parameter-overrides") + 1:cmd.index("--capabilities")]


class AnalysisStep(unittest.TestCase):
    def test_deploys_the_template_with_the_prefix_lists_and_capability_iam(self):
        h = Harness("analysis")
        h.step("analysis")
        (cmd,) = h.calls
        self.assertIn("observatorygrid-analysis", cmd)
        self.assertIn("infrastructure/analysis.yaml", cmd)
        self.assertEqual(cmd[cmd.index("--capabilities") + 1], "CAPABILITY_IAM")
        self.assertEqual(h.params(), ["S3PrefixListId=pl-0123abcd", "DynamoDbPrefixListId=pl-0123abcd"])
        names = [q[q.index("--filters") + 1] for q in h.queries if "describe-managed-prefix-lists" in q]
        self.assertEqual(names, ["Name=prefix-list-name,Values=com.amazonaws.us-east-2.s3",
                                 "Name=prefix-list-name,Values=com.amazonaws.us-east-2.dynamodb"])

    def test_passes_the_image_tag_once_the_commits_image_is_pushed(self):
        h = Harness("analysis", pushed=True)
        h.step("analysis")
        self.assertIn(f"ImageTag={SHA}", h.params())

    def test_an_unpushed_explicit_tag_is_refused(self):
        h = Harness("analysis", "--image-tag", SHA)
        with self.assertRaises(deploy.DeployError):
            h.step("analysis")
        self.assertEqual(h.calls, [])

    def test_image_tag_must_be_a_full_sha(self):
        with self.assertRaises(SystemExit), contextlib.redirect_stderr(io.StringIO()):
            deploy.parse_args(["analysis", "--image-tag", "latest"])

    def test_operator_email_is_passed_only_when_given(self):
        h = Harness("analysis", "--operator-email", "ops@example.com")
        h.step("analysis")
        self.assertIn("OperatorEmail=ops@example.com", h.params())

    def test_review_and_dry_run_print_the_checks_and_the_readme_lists_them(self):
        readme = (ROOT / "infrastructure" / "README.md").read_text()
        for flag in ("--review", "--dry-run"):
            h = Harness("analysis", flag)
            text = h.step("analysis")
            self.assertIn("Before executing observatorygrid-analysis", text, flag)
            for check in deploy.ANALYSIS_REVIEW_CHECKS:
                self.assertIn(check, text, flag)
        self.assertNotIn("Before executing", Harness("analysis").step("analysis"))
        for name in ("TaskSecurityGroup", "EndpointSecurityGroup", "PrivateSubnetA", "observatorygrid-analysis",
                     "ExecutionRole", "TaskRole", "StateMachineRole", "OperatorTopic", "analysis-image",
                     "--operator-email", "--image-tag", "EcrAuthToken"):
            self.assertIn(name, readme, name)


class AnalysisImageStep(unittest.TestCase):
    def test_builds_logs_in_and_pushes_the_commits_tag(self):
        h = Harness("analysis-image")
        h.step("analysis-image")
        image = f"{URI}:{SHA}"
        self.assertEqual(h.calls, [
            ["docker", "build", "--platform", "linux/amd64", "--tag", image, "analysis/"],
            ["docker-login", "111122223333.dkr.ecr.us-east-2.amazonaws.com"],
            ["docker", "push", image],
        ])

    def test_an_already_pushed_tag_is_not_rebuilt(self):
        h = Harness("analysis-image", pushed=True)
        h.step("analysis-image")
        self.assertEqual(h.calls, [])

    def test_uncommitted_changes_are_refused(self):
        h = Harness("analysis-image")
        with self.assertRaises(deploy.DeployError):
            h.step("analysis-image", dirty=" M analysis/Dockerfile")
        self.assertEqual(h.calls, [])

    def test_review_builds_without_pushing(self):
        h = Harness("analysis-image", "--review")
        h.step("analysis-image")
        self.assertEqual([c[:2] for c in h.calls], [["docker", "build"]])

    def test_dry_run_prints_the_login_without_fetching_the_password(self):
        deployer = deploy.Deployer(deploy.parse_args(["analysis-image", "--dry-run"]))
        out = io.StringIO()
        with contextlib.redirect_stdout(out), mock.patch.object(deploy.subprocess, "run") as run:
            deployer.docker_login("registry.example")
        run.assert_not_called()
        self.assertIn("aws ecr get-login-password --region us-east-2 | docker login", out.getvalue())

    def test_login_passes_the_password_on_stdin_and_never_prints_it(self):
        deployer = deploy.Deployer(deploy.parse_args(["analysis-image"]))
        results = [mock.Mock(returncode=0, stdout="s3cr3t-token", stderr=""), mock.Mock(returncode=0, stderr="")]
        out = io.StringIO()
        with contextlib.redirect_stdout(out), mock.patch.object(deploy.subprocess, "run", side_effect=results) as run:
            deployer.docker_login("registry.example")
        login = run.call_args_list[1]
        self.assertEqual(login.args[0][-2:], ["--password-stdin", "registry.example"])
        self.assertEqual(login.kwargs["input"], "s3cr3t-token")
        self.assertNotIn("s3cr3t-token", out.getvalue())


class ApiStepPassesTheStateMachine(unittest.TestCase):
    def run_api(self, outputs):
        h = Harness("api", outputs=outputs)
        h.step("api")
        (cmd,) = [c for c in h.calls if c[:3] == ["aws", "cloudformation", "deploy"]]
        return cmd

    def test_passed_once_the_analysis_stack_exists(self):
        arn = "arn:aws:states:us-east-2:111122223333:stateMachine:observatorygrid-analysis"
        cmd = self.run_api({("analysis", "StateMachineArn"): arn})
        self.assertIn(f"AnalysisStateMachineArn={arn}", cmd)

    def test_left_unchanged_without_it(self):
        cmd = self.run_api({})
        self.assertFalse(any(a.startswith("AnalysisStateMachineArn=") for a in cmd))


if __name__ == "__main__":
    unittest.main()
