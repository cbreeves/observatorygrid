# SPDX-License-Identifier: Apache-2.0
"""local-infra/guard.py refuses anything that could reach AWS. Needs no Docker."""
import importlib.util
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
GUARD = ROOT / "local-infra" / "guard.py"
spec = importlib.util.spec_from_file_location("og_local_guard", GUARD)
guard = importlib.util.module_from_spec(spec)
spec.loader.exec_module(guard)


def good_env():
    env = {"AWS_ACCESS_KEY_ID": "local", "AWS_SECRET_ACCESS_KEY": "local", "AWS_REGION": "us-east-1",
           "AWS_DEFAULT_REGION": "us-east-1", "AWS_CONFIG_FILE": "/dev/null", "AWS_SHARED_CREDENTIALS_FILE": "/dev/null"}
    for service in guard.REQUIRED_SERVICES:
        env[f"AWS_ENDPOINT_URL_{service}"] = "http://127.0.0.1:5001"
    env["AWS_ENDPOINT_URL_KMS"] = "http://local-kms:8080"
    return env


class Guard(unittest.TestCase):
    def test_local_environment_passes(self):
        self.assertEqual(guard.check_process_environment(good_env()), [])

    def test_env_sh_passes_the_guard(self):
        out = subprocess.run(["bash", "-c", f'source "{ROOT}/local-infra/env.sh" && python3 "{GUARD}"'], capture_output=True, text=True,
                             env={"PATH": os.environ["PATH"], "AWS_PROFILE": "prod", "AWS_SESSION_TOKEN": "x", "AWS_ACCESS_KEY_ID": "AKIAREAL"})
        self.assertEqual(out.returncode, 0, out.stderr)

    def test_real_endpoint_refused(self):
        for url in ("https://dynamodb.us-east-1.amazonaws.com", "http://localhost.evil.example", "http://10.0.0.5:5000", "ftp://localhost"):
            env = good_env()
            env["AWS_ENDPOINT_URL_DYNAMODB"] = url
            self.assertTrue(guard.check_process_environment(env), url)

    def test_missing_endpoint_refused(self):
        env = good_env()
        del env["AWS_ENDPOINT_URL_COGNITO_IDENTITY_PROVIDER"]
        self.assertTrue(any("COGNITO_IDENTITY_PROVIDER" in p for p in guard.check_process_environment(env)))

    def test_extra_service_endpoint_must_also_be_local(self):
        env = good_env()
        env["AWS_ENDPOINT_URL_S3"] = "https://s3.amazonaws.com"
        self.assertTrue(guard.check_process_environment(env))
        env["AWS_ENDPOINT_URL"] = "https://example.amazonaws.com"
        del env["AWS_ENDPOINT_URL_S3"]
        self.assertTrue(guard.check_process_environment(env))

    def test_real_credentials_refused(self):
        for name, value in (("AWS_ACCESS_KEY_ID", "AKIAEXAMPLE"), ("AWS_SECRET_ACCESS_KEY", "secret")):
            env = good_env()
            env[name] = value
            self.assertTrue(guard.check_process_environment(env), name)

    def test_profile_token_and_role_refused(self):
        for name in guard.MUST_BE_UNSET:
            env = good_env()
            env[name] = "x"
            self.assertTrue(guard.check_process_environment(env), name)

    def test_config_files_and_region(self):
        env = good_env()
        env["AWS_CONFIG_FILE"] = "/home/me/.aws/config"
        self.assertTrue(guard.check_process_environment(env))
        env = good_env()
        env["AWS_REGION"] = "eu-west-1"
        self.assertTrue(guard.check_process_environment(env))
        env = good_env()
        del env["AWS_SHARED_CREDENTIALS_FILE"]
        self.assertTrue(guard.check_process_environment(env))

    def test_command_line_refuses_with_a_message(self):
        out = subprocess.run([sys.executable, "-I", str(GUARD)], capture_output=True, text=True,
                             env={"PATH": os.environ["PATH"], "AWS_PROFILE": "prod"})
        self.assertEqual(out.returncode, 1)
        self.assertIn("refusing to continue", out.stderr)

    def test_env_json(self):
        good = {"AuthFunction": {k: v for k, v in good_env().items() if k not in ("AWS_CONFIG_FILE", "AWS_SHARED_CREDENTIALS_FILE")}}
        bad = json.loads(json.dumps(good))
        bad["AuthFunction"]["AWS_ENDPOINT_URL_KMS"] = "https://kms.us-east-1.amazonaws.com"
        with tempfile.TemporaryDirectory() as tmp:
            for name, data in (("good.json", good), ("bad.json", bad), ("empty.json", {})):
                (Path(tmp) / name).write_text(json.dumps(data))
            self.assertEqual(guard.check_env_json(str(Path(tmp) / "good.json")), [])
            self.assertTrue(guard.check_env_json(str(Path(tmp) / "bad.json")))
            self.assertTrue(guard.check_env_json(str(Path(tmp) / "empty.json")))

    def test_env_json_token_verification_reads_local_jwks(self):
        base = {k: v for k, v in good_env().items() if k not in ("AWS_CONFIG_FILE", "AWS_SHARED_CREDENTIALS_FILE")}
        local = "http://moto-shim:5001/us-east-1_x/.well-known/jwks.json"
        cases = {
            "local.json": ({**base, "USER_POOL_ID": "us-east-1_x", "COGNITO_JWKS_URI": local}, True),
            "no-pool.json": (base, True),  # a function that verifies no tokens needs no JWKS
            "missing.json": ({**base, "USER_POOL_ID": "us-east-1_x"}, False),
            "aws.json": ({**base, "USER_POOL_ID": "us-east-1_x", "COGNITO_JWKS_URI":
                          "https://cognito-idp.us-east-1.amazonaws.com/us-east-1_x/.well-known/jwks.json"}, False),
        }
        with tempfile.TemporaryDirectory() as tmp:
            for name, (env, ok) in cases.items():
                (Path(tmp) / name).write_text(json.dumps({"AuthFunction": env}))
                problems = guard.check_env_json(str(Path(tmp) / name))
                self.assertEqual(problems == [], ok, (name, problems))

    def test_generated_env_passes(self):
        gen_spec = importlib.util.spec_from_file_location("og_gen2", ROOT / "local-infra" / "generate.py")
        gen = importlib.util.module_from_spec(gen_spec)
        gen_spec.loader.exec_module(gen)
        with tempfile.TemporaryDirectory() as tmp:
            files = gen.generate(Path(tmp))
            (Path(tmp) / "env.json").write_text(files["env.json"])
            self.assertEqual(guard.check_env_json(str(Path(tmp) / "env.json")), [])


if __name__ == "__main__":
    unittest.main()
