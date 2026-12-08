#!/usr/bin/env python3
"""Deploy ObservatoryGrid's CloudFormation stacks and publish the site.

Each step runs the AWS CLI and npm commands documented in README.md, printing
each command before it runs. Keep the two in sync: when a step changes here,
update its README section, and the reverse.

    python3 infrastructure/deploy.py <step> [<step> ...] [options]

Steps (run in the order given):
    lint          cfn-lint every template
    certificate   ACM certificate (us-east-1)
    hosting       S3 + CloudFront; routes /api/* when the API stack exists
    site          build the React site, sync it to S3, invalidate CloudFront
    email         SES identity, DKIM, MAIL FROM, contact list
    email-status  show SES verification status (add --wait to block until verified)
    identity      Cognito user pool and app client (refuses until SES is verified)
    artifacts     Lambda code bucket
    api           test, build, package, and deploy the API
    foundation    certificate hosting site
    app           email identity artifacts api hosting site

Only the Python standard library is used; the AWS CLI must be on PATH.
"""
from __future__ import annotations

import argparse
import json
import os
import shlex
import shutil
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
INFRA = ROOT / "infrastructure"

DOMAIN = "observatorygrid.space"
REGION = "us-east-2"
CERT_REGION = "us-east-1"  # CloudFront requires its certificate here.
DEFAULT_PROFILE = "ObservatoryGrid-AdminAccess"
TAGS = ["Project=ObservatoryGrid", "ManagedBy=CloudFormation"]

STACKS = {
    "certificate": "observatorygrid-certificate",
    "hosting": "observatorygrid-hosting",
    "email": "observatorygrid-email",
    "identity": "observatorygrid-identity",
    "artifacts": "observatorygrid-artifacts",
    "api": "observatorygrid-api",
}

PROVIDER_SECRETS = {
    "google": ("observatorygrid/idp/google", "client_secret"),
    "facebook": ("observatorygrid/idp/facebook", "client_secret"),
    "apple": ("observatorygrid/idp/apple", "private_key"),
}

GROUPS = {
    "foundation": ["certificate", "hosting", "site"],
    "app": ["email", "identity", "artifacts", "api", "hosting", "site"],
}


class DeployError(Exception):
    pass


class Deployer:
    def __init__(self, args: argparse.Namespace):
        self.args = args
        self.env = dict(os.environ, AWS_PROFILE=args.profile)
        # Preview modes leave stacks unchanged, so later steps may find missing outputs.
        self.preview = args.dry_run or args.review

    # -- command helpers -------------------------------------------------

    def run(self, cmd: list[str], mutating: bool = True) -> None:
        """Print and run a command. Dry runs print mutating commands (including
        local builds) without running them."""
        print(f"\n$ {shlex.join(cmd)}", flush=True)
        if mutating and self.args.dry_run:
            print("  (dry run: not executed)")
            return
        result = subprocess.run(cmd, cwd=ROOT, env=self.env)
        if result.returncode != 0:
            raise DeployError(f"command failed with exit code {result.returncode}")

    def query(self, cmd: list[str]) -> str | None:
        """Run a read-only AWS CLI command quietly; None if it fails."""
        result = subprocess.run(cmd, cwd=ROOT, env=self.env, capture_output=True, text=True)
        if result.returncode != 0:
            return None
        value = result.stdout.strip()
        return None if value in ("", "None") else value

    def output(self, step: str, key: str, region: str = REGION, required: bool = True) -> str | None:
        value = self.query([
            "aws", "cloudformation", "describe-stacks", "--region", region,
            "--stack-name", STACKS[step],
            "--query", f"Stacks[0].Outputs[?OutputKey=='{key}'].OutputValue",
            "--output", "text",
        ])
        if value is None and required:
            if self.preview:
                return f"<{STACKS[step]}.{key}>"
            raise DeployError(f"{STACKS[step]} has no {key} output; deploy the {step} step first")
        return value

    def zone_id(self) -> str:
        if not hasattr(self, "_zone_id"):
            value = self.query([
                "aws", "route53", "list-hosted-zones-by-name", "--dns-name", DOMAIN,
                "--query",
                f"HostedZones[?Name==`{DOMAIN}.` && Config.PrivateZone==`false`].Id | [0]",
                "--output", "text",
            ])
            zone = (value or "").rsplit("/", 1)[-1]
            if not zone.startswith("Z"):
                raise DeployError(
                    f"no public hosted zone found for {DOMAIN} (got {value!r}); "
                    f"check the profile ({self.args.profile}) and its credentials"
                )
            print(f"Hosted zone: {zone}")
            self._zone_id = zone
        return self._zone_id

    def deploy(self, step: str, template: Path, params: list[str] | None = None,
               region: str = REGION, capabilities: list[str] | None = None) -> None:
        cmd = [
            "aws", "cloudformation", "deploy", "--region", region,
            "--stack-name", STACKS[step],
            "--template-file", str(template.relative_to(ROOT)),
        ]
        if params:
            cmd += ["--parameter-overrides", *params]
        if capabilities:
            cmd += ["--capabilities", *capabilities]
        cmd += ["--tags", *TAGS, "--no-fail-on-empty-changeset"]
        if self.args.review:
            cmd.append("--no-execute-changeset")
        self.run(cmd)

    def heading(self, text: str) -> None:
        print(f"\n=== {text} ===", flush=True)

    # -- steps -----------------------------------------------------------

    def step_lint(self) -> None:
        self.heading("Lint templates")
        if not shutil.which("cfn-lint"):
            raise DeployError("cfn-lint is not on PATH (pip install cfn-lint)")
        # W3002: api.yaml's local CodeUri paths are expected; the api step packages them.
        self.run(["cfn-lint", "--ignore-checks", "W3002", "--", *sorted(str(p.relative_to(ROOT)) for p in INFRA.glob("*.yaml"))], mutating=False)

    def step_certificate(self) -> None:
        self.heading("Certificate (us-east-1)")
        self.deploy("certificate", INFRA / "certificate.yaml",
                    [f"HostedZoneId={self.zone_id()}"], region=CERT_REGION)

    def step_hosting(self) -> None:
        self.heading("Hosting")
        params = [
            f"HostedZoneId={self.zone_id()}",
            f"CertificateArn={self.output('certificate', 'CertificateArn', region=CERT_REGION)}",
        ]
        # Route /api/* once the API exists. Omitting the parameter keeps its current value.
        api_origin = self.output("api", "ApiOriginDomainName", required=False)
        if api_origin:
            params.append(f"ApiOriginDomainName={api_origin}")
        else:
            print("API stack not found: /api/* routing is left unchanged.")
        self.deploy("hosting", INFRA / "hosting.yaml", params)

    def step_site(self) -> None:
        self.heading("Publish the site")
        bucket = self.output("hosting", "SiteBucketName")
        distribution = self.output("hosting", "CloudFrontDistributionId")
        self.run(["npm", "--prefix", "site", "ci"])
        self.run(["npm", "--prefix", "site", "run", "build"])
        self.run(["aws", "s3", "sync", "site/dist/", f"s3://{bucket}/", "--delete"])
        self.run(["aws", "cloudfront", "create-invalidation",
                  "--distribution-id", distribution, "--paths", "/*"])

    def step_email(self) -> None:
        self.heading("Email (SES)")
        self.deploy("email", INFRA / "email.yaml", [f"HostedZoneId={self.zone_id()}"])
        if not self.preview:
            self.email_status(wait=self.args.wait)

    def step_email_status(self) -> None:
        self.heading("SES verification status")
        self.email_status(wait=self.args.wait)

    def email_status(self, wait: bool) -> bool:
        deadline = time.monotonic() + self.args.wait_minutes * 60
        while True:
            raw = self.query([
                "aws", "sesv2", "get-email-identity", "--region", REGION,
                "--email-identity", DOMAIN,
                "--query",
                "{verified:VerifiedForSendingStatus,dkim:DkimAttributes.Status,"
                "mailFrom:MailFromAttributes.MailFromDomainStatus}",
                "--output", "json",
            ])
            status = json.loads(raw) if raw else None
            print(f"SES {DOMAIN}: {status or 'identity not found'}", flush=True)
            if status and status.get("verified"):
                return True
            if not wait or time.monotonic() >= deadline:
                return False
            time.sleep(30)

    def step_identity(self) -> None:
        self.heading("Identity (Cognito)")
        if not self.preview and not self.email_status(wait=self.args.wait):
            raise DeployError(
                "SES is not verified for sending yet; Cognito cannot use it. "
                "Rerun with --wait, or check with the email-status step."
            )
        # identity.yaml no longer exports its provider list. CloudFormation refuses
        # to remove an export another stack still imports, so the API must be
        # redeployed (it now reads providers from Cognito) before identity.
        importers = self.query([
            "aws", "cloudformation", "list-imports", "--region", REGION,
            "--export-name", "observatorygrid-enabled-providers",
            "--query", "Imports", "--output", "text",
        ])
        if importers:
            raise DeployError(
                f"{importers} still imports observatorygrid-enabled-providers. "
                "Deploy the api step first (once), then identity."
            )
        a = self.args
        params: list[str] = []
        if a.cognito_domain_prefix:
            params.append(f"CognitoDomainPrefix={a.cognito_domain_prefix}")
        enable = {}
        if a.google_client_id:
            enable["google"] = ["EnableGoogle=true", f"GoogleClientId={a.google_client_id}"]
        if a.facebook_app_id:
            enable["facebook"] = ["EnableFacebook=true", f"FacebookAppId={a.facebook_app_id}"]
        apple = [a.apple_services_id, a.apple_team_id, a.apple_key_id]
        if any(apple):
            if not all(apple):
                raise DeployError("Apple needs --apple-services-id, --apple-team-id, and --apple-key-id together")
            enable["apple"] = ["EnableApple=true", f"AppleServicesId={apple[0]}",
                               f"AppleTeamId={apple[1]}", f"AppleKeyId={apple[2]}"]
        for provider in a.disable_provider or []:
            if provider in enable:
                raise DeployError(f"{provider} is both enabled and disabled")
            params.append(f"Enable{provider.capitalize()}=false")
        for provider, provider_params in enable.items():
            name, key = PROVIDER_SECRETS[provider]
            if not self.query(["aws", "secretsmanager", "describe-secret", "--region", REGION,
                               "--secret-id", name, "--query", "Name", "--output", "text"]):
                raise DeployError(f"create the Secrets Manager secret {name} (key {key}) before enabling {provider}")
            params += provider_params
        # Providers not named keep their current setting (off when the stack is first created).
        self.deploy("identity", INFRA / "identity.yaml", params or None)
        if not self.preview:
            print(f"\nSocial redirect URI: {self.output('identity', 'SocialRedirectUri')}")

    def step_artifacts(self) -> None:
        self.heading("Artifacts bucket")
        self.deploy("artifacts", INFRA / "artifacts.yaml")

    def step_api(self) -> None:
        self.heading("API")
        self.run(["npm", "--prefix", "api", "ci"])
        self.run(["npm", "--prefix", "api", "test"])
        self.run(["npm", "--prefix", "api", "run", "build"])
        bucket = self.output("artifacts", "ArtifactsBucketName")
        # Packaging uploads code to S3, so a dry run skips it.
        self.run([
            "aws", "cloudformation", "package", "--region", REGION,
            "--template-file", "infrastructure/api.yaml",
            "--s3-bucket", bucket, "--s3-prefix", "api",
            "--output-template-file", "api/dist/api.packaged.yaml",
        ])
        params = []
        if self.args.authorizer_cache_seconds is not None:
            params.append(f"AuthorizerCacheSeconds={self.args.authorizer_cache_seconds}")
        self.deploy("api", ROOT / "api" / "dist" / "api.packaged.yaml", params or None,
                    capabilities=["CAPABILITY_IAM"])


STEP_NAMES = ["lint", "certificate", "hosting", "site", "email", "email-status",
              "identity", "artifacts", "api"]


def parse_args(argv: list[str]) -> argparse.Namespace:
    p = argparse.ArgumentParser(
        description=__doc__.split("\n\n")[0],
        epilog="See infrastructure/README.md for what each step deploys and its prerequisites.",
    )
    p.add_argument("steps", nargs="+", metavar="step", choices=STEP_NAMES + list(GROUPS),
                   help=f"one or more of: {', '.join(STEP_NAMES + list(GROUPS))}")
    p.add_argument("--profile", default=os.environ.get("AWS_PROFILE", DEFAULT_PROFILE),
                   help=f"AWS profile (default: $AWS_PROFILE or {DEFAULT_PROFILE})")
    mode = p.add_mutually_exclusive_group()
    mode.add_argument("--review", action="store_true",
                      help="create change sets without executing them (adds --no-execute-changeset)")
    mode.add_argument("--dry-run", action="store_true",
                      help="print the commands that would change anything instead of running them")
    p.add_argument("--wait", action="store_true",
                   help="wait for SES verification (email, email-status, identity)")
    p.add_argument("--wait-minutes", type=int, default=30, help="how long --wait waits (default 30)")

    idp = p.add_argument_group("identity step")
    idp.add_argument("--cognito-domain-prefix")
    idp.add_argument("--google-client-id", help="enable Google with this OAuth client ID")
    idp.add_argument("--facebook-app-id", help="enable Facebook with this app ID")
    idp.add_argument("--apple-services-id", help="enable Apple (with --apple-team-id and --apple-key-id)")
    idp.add_argument("--apple-team-id")
    idp.add_argument("--apple-key-id")
    idp.add_argument("--disable-provider", action="append", choices=sorted(PROVIDER_SECRETS),
                     help="turn a social provider off (repeatable)")

    api = p.add_argument_group("api step")
    api.add_argument("--authorizer-cache-seconds", type=int,
                     help="seconds API Gateway caches authorizer results (template default 0)")
    return p.parse_args(argv)


def main(argv: list[str]) -> int:
    args = parse_args(argv)
    # Run in the order given, repeats included: a hosting deploy after the API
    # exists is what turns on /api/* routing, and an unchanged stack is a no-op.
    steps = [step for name in args.steps for step in GROUPS.get(name, [name])]

    if not shutil.which("aws"):
        print("error: the AWS CLI is not on PATH", file=sys.stderr)
        return 1
    mode = " (dry run)" if args.dry_run else " (review: change sets only)" if args.review else ""
    print(f"Profile {args.profile}; steps: {' '.join(steps)}{mode}")

    deployer = Deployer(args)
    for step in steps:
        try:
            getattr(deployer, "step_" + step.replace("-", "_"))()
        except DeployError as err:
            print(f"\nerror in {step}: {err}", file=sys.stderr)
            return 1
        except KeyboardInterrupt:
            print(f"\ninterrupted during {step}", file=sys.stderr)
            return 130
    print("\nDone.")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
