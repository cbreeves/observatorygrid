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
    authz-bootstrap  make --admin-email the first admin (idempotent; lockout recovery)
    authz-uses    recount each permission's uses (idempotent back-fill; authz-bootstrap runs it too)
    costs-fetch   invoke the platform costs fetch now (normally daily at 07:00 UTC)
    analysis      frame-analysis stack: private VPC, endpoints, ECR, ECS, state machine
    analysis-image  build the analysis image (analysis/) and push it to ECR, tagged with the git SHA
    origin-secret write a new random origin secret (SSM parameter) that CloudFront sends to the API
    foundation    certificate hosting site
    app           email identity artifacts api hosting site
    origin-rotate origin-secret api hosting api (rotate the origin secret without downtime)

Only the Python standard library is used; the AWS CLI must be on PATH (and Docker
for analysis-image).
"""
from __future__ import annotations

import argparse
import json
import os
import re
import secrets
import shlex
import shutil
import subprocess
import sys
import tempfile
import time
import uuid
from datetime import datetime, timezone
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
    "analysis": "observatorygrid-analysis",
}

PROVIDER_SECRETS = {
    "google": ("observatorygrid/idp/google", "client_secret"),
    "facebook": ("observatorygrid/idp/facebook", "client_secret"),
    "apple": ("observatorygrid/idp/apple", "private_key"),
}

GROUPS = {
    "foundation": ["certificate", "hosting", "site"],
    "app": ["email", "identity", "artifacts", "api", "hosting", "site"],
    # README "Origin secret": the API accepts the new and the old secret, CloudFront switches to the
    # new one, then the API stops accepting the old one.
    "origin-rotate": ["origin-secret", "api", "hosting", "api"],
}

# The secret CloudFront adds to API requests as x-og-origin-verify (docs/design/authorization.md §13).
# A standard-tier String parameter (free); both templates resolve it by version at deploy time.
ORIGIN_PARAMETER = "/observatorygrid/origin-verify"


# What the human checks in the api step's change set before executing it (README "5. API").
# Printed by `api --review` and `api --dry-run`.
API_REVIEW_CHECKS = [
    # Observations storage (T-071, docs/design/request-responses.md §8).
    "ObservationsBucket (observatorygrid-observations-<account>-<region>) is new: Add, never Modify/Replace; "
    "public access block all on, BucketOwnerEnforced, SSE-KMS with ObservationsKey and bucket key on, "
    "CORS PUT only from https://<DomainName>, lifecycle aborts incomplete multipart uploads after 7 days, "
    "event notification to ObservationInspectFunction for responses/",
    "ObservationsBucketPolicy holds only the RequireTLS deny",
    "ObservationsKey and alias/observatorygrid-observations are new; the key policy grants only the account "
    "root, ResponsesRole (GenerateDataKey, Decrypt) and ObservationInspectRole (Decrypt), both via S3 "
    "and this bucket only",
    "ResponsesTable is new (pk/sk, GSIs by-observer and by-retention, data key, PITR); no existing table "
    "shows Replacement",
    "ResponsesRole, ObservationInspectRole, ResponsesSweepRole and the two observations-key policies: "
    "no '*' action or resource; S3 only on <bucket>/responses/* (ListBucket by prefix responses/)",
    "ResponsesFunction, ObservationInspectFunction, ResponsesSweepFunction are placeholders; no new API "
    "route; ResponsesSweepSchedule runs daily at 00:45 UTC",
    # Frame analysis (T-081, docs/design/frame-analysis.md §6).
    "ResponsesStartAnalysis appears only once the analysis stack exists: states:StartExecution on the "
    "observatorygrid-analysis state machine only; the five new exports (observatorygrid-observations-bucket, "
    "-observations-key-arn, -responses-table-arn, -responses-table-name, -data-key-arn) are Adds",
    # Analysis pipeline (T-082, docs/design/frame-analysis.md §6-§8).
    "ResponsesStartAnalysis also allows states:StopExecution on executions of observatorygrid-analysis only "
    "(arn:...:execution:observatorygrid-analysis:*); the routes GET /api/responses/{id}/analysis and "
    "POST /api/responses/{id}/analysis/rerun are Adds (run authz-bootstrap afterwards)",
    "AnalysisReadyFunction, AnalysisReadyRole and AnalysisReadyLogGroup are Adds: the role has GetItem and "
    "UpdateItem on ResponsesTable in REQ# partitions, GetItem on RequestsTable (REQ#) and ProfileTable, "
    "ses:SendEmail on the identity and configuration set only; no Lambda permission (only the analysis "
    "state machine's role invokes it); the export observatorygrid-analysis-ready-function-arn is an Add",
    # Request-fit report (T-100, docs/design/frame-analysis.md section 3.5).
    "AnalysisReadyRole's Responses statement gains dynamodb:Query (ResponsesTable, REQ# partitions only, no "
    "index) to read a response's analysis rows; AnalysisReadyFunction is a Modify (512 MB, 50 s)",
    # Photometry (T-104, docs/design/photometry.md): the analysis stack's photometry task reads comparison stars.
    "the exports observatorygrid-requests-table-arn and observatorygrid-requests-table-name are Adds (the "
    "RequestsTableName output gains an export); the route GET /api/responses/{id}/photometry is an Add (run "
    "authz-bootstrap afterwards)",
    # Origin verification (T-126, docs/design/authorization.md section 13).
    "every function behind the HTTP API (Auth, Profile, UsageCollect, Admin, Researcher, UsageRead, Inbox, "
    "Equipment, Requests, Responses, Costs) is a Modify that adds only ORIGIN_VERIFY and "
    "ORIGIN_VERIFY_PREVIOUS; no IAM change; OriginVerifyVersion is the version the hosting stack sends, or "
    "the new one with OriginVerifyPreviousVersion set to the one it sends",
    # Responses API hardening (T-124, docs/design/request-responses.md sections 4 and 8).
    "ResponsesRole is a Modify: it gains ObservationList (s3:ListBucket on the observations bucket only, "
    "condition s3:prefix responses/*), so a missing upload answers 409, not 500; ResponsesSweepRole is a "
    "Modify: it gains ObserverIndex (dynamodb:Query on ResponsesTable/index/by-observer only) for the weekly "
    "quota check; no '*' action or resource",
]

# What the human checks in the analysis step's change set (README "9. Frame analysis").
# Printed by `analysis --review` and `analysis --dry-run`.
ANALYSIS_REVIEW_CHECKS = [
    "Vpc has no InternetGateway, NatGateway, EgressOnlyInternetGateway or Route resource: the route table "
    "holds only the local route and the S3 and DynamoDB gateway endpoints",
    "TaskSecurityGroup has no inbound rule; its outbound rules are TCP 443 to the S3 and DynamoDB prefix "
    "lists and to EndpointSecurityGroup only",
    "the ecr.api, ecr.dkr and logs interface endpoints are in PrivateSubnetA only, with private DNS; every "
    "endpoint policy names only the repository, the log group, <bucket>/responses/*, ResponsesTable, "
    "RequestsTable (Query only, ComparisonStars) (and "
    "the regional ECR layer bucket)",
    "Repository observatorygrid-analysis: IMMUTABLE tags, scan on push, lifecycle keeps 5 images",
    "ExecutionRole, TaskRole and StateMachineRole have no '*' action or resource, except the approved "
    "exception: EcrAuthToken (ecr:GetAuthorizationToken on '*') on ExecutionRole and in the ecr.api endpoint "
    "policy (principal ExecutionRole), docs/design/frame-analysis.md section 6; TaskRole reaches S3 only "
    "on <bucket>/responses/*, ResponsesTable only in REQ# partitions and RequestsTable only by Query in REQ# "
    "partitions (ComparisonStars, T-104)",
    "AnalyzeTaskDefinition, PhotometryTaskDefinition and ArchiveTaskDefinition: X86_64, 2 vCPU, 8 GB, 50 GiB "
    "ephemeral, image tag "
    "is the commit you pushed with analysis-image (':unset' before the first push)",
    "StateMachine observatorygrid-analysis: Spot, retried once on Spot then on demand, 6 h per task, "
    "analysis failure marks the response analysis-failed and still archives; a finished analysis invokes "
    "the analysis-ready function (NotifyReady), whose failure never stops the archive; StateMachineRole's "
    "NotifyAnalysisReady allows lambda:InvokeFunction on that one function only",
    "Photometry (T-104) runs only when the execution input has photometry: true (NeedsPhotometry), Spot then "
    "on demand, 6 h; its failure sets only photometryStatus (MarkPhotometryFailed) and always goes on to "
    "Archive; RunAnalysisTasks names the photometry family as well",
    "FailedExecutionsAlarm notifies OperatorTopic (observatorygrid-operator); with --operator-email, confirm "
    "the subscription from the email SNS sends",
]

BOOTSTRAP_ACTOR = "bootstrap"
# Route requirements the bootstrap writes (docs/design/authorization.md §6).
BOOTSTRAP_AUTHENTICATED_ROUTES = ["GET /api/profile", "PATCH /api/profile", "GET /api/me"]
# Usage read routes (docs/design/usage-counting.md §4): their own permission, granted to admin.
BOOTSTRAP_USAGE_READ_ROUTES = ["GET /api/usage/counters", "GET /api/usage/lambda"]
# Researcher applications, applicant routes (docs/design/researcher-applications.md §4, §5).
BOOTSTRAP_RESEARCHER_ROUTES = ["GET /api/researcher/application", "POST /api/researcher/application",
                               "PUT /api/researcher/application",
                               "POST /api/researcher/application/withdraw"]
# Researcher applications, review routes (same design, §4, §5): their own permission, granted to admin.
BOOTSTRAP_REVIEW_ROUTES = ["GET /api/researcher-applications", "GET /api/researcher-applications/{id}",
                           "POST /api/researcher-applications/{id}/decision",
                           "POST /api/researcher-applications/{id}/email-preview",
                           "PUT /api/researcher-applications/{id}/resubmission"]
# Contact form, signed-in submit (docs/design/contact-inbox.md §4). POST /api/contact is public.
BOOTSTRAP_CONTACT_ROUTES = ["POST /api/contact/me"]
# Admin Inbox routes (same design, §4): their own permission, granted to admin. They are under
# /api/admin/, so the authorizer's admin floor also requires `admin` (and MFA).
BOOTSTRAP_INBOX_ROUTES = ["GET /api/admin/inbox", "GET /api/admin/inbox/count", "GET /api/admin/inbox/{id}",
                          "PUT /api/admin/inbox/{id}", "POST /api/admin/inbox/{id}/replies",
                          "PUT /api/admin/inbox/{id}/issue"]
# Observers' equipment (docs/design/equipment.md §7): the observer permission, a default grant.
BOOTSTRAP_EQUIPMENT_ROUTES = ["GET /api/equipment",
                              "POST /api/equipment/items/{id}", "PUT /api/equipment/items/{id}",
                              "DELETE /api/equipment/items/{id}",
                              "POST /api/equipment/trains/{id}", "PUT /api/equipment/trains/{id}",
                              "DELETE /api/equipment/trains/{id}",
                              "POST /api/equipment/sites/{id}", "PUT /api/equipment/sites/{id}",
                              "DELETE /api/equipment/sites/{id}",
                              "PUT /api/equipment/profile"]
# Science requests, researcher routes (docs/design/science-requests.md §9): requests:create, granted
# to the researcher role. The moderation routes are under /api/admin, so they require `admin` like
# every admin route (found in api.yaml); the requests function also requires requests:moderate.
BOOTSTRAP_REQUESTS_ROUTES = ["GET /api/requests/mine", "POST /api/requests",
                             "PUT /api/requests/{id}", "DELETE /api/requests/{id}",
                             "POST /api/requests/{id}/publish", "POST /api/requests/{id}/close",
                             "POST /api/requests/{id}/cancel", "GET /api/requests/{id}/commitments"]
# Science requests, observer routes (same design, §6, §7): search, commitments and researcher
# details need the observer permission (a default grant; admins are excluded from it).
BOOTSTRAP_REQUESTS_OBSERVER_ROUTES = ["GET /api/requests/search", "GET /api/requests/committed",
                                      "POST /api/requests/{id}/commitments",
                                      "PUT /api/requests/{id}/commitments",
                                      "POST /api/requests/{id}/commitments/withdraw",
                                      "GET /api/requests/{id}/researcher"]
# GET /api/requests/{id} serves the owner (requests:create) and observers alike, so the route map
# requires only `authenticated`; the requests function decides (and answers 403 to anyone else).
BOOTSTRAP_REQUESTS_SHARED_ROUTES = ["GET /api/requests/{id}"]
# Platform costs (docs/design/platform-costs.md §5): any signed-in user (behind the `costs` flag).
BOOTSTRAP_COSTS_ROUTES = ["GET /api/costs"]
# Responses to science requests (docs/design/request-responses.md §10), behind the `responses`
# flag. Observer routes: the observer permission (the caller's own commitment and response are
# checked in code).
BOOTSTRAP_RESPONSES_OBSERVER_ROUTES = ["POST /api/requests/{id}/responses", "GET /api/responses/mine",
                                       "PUT /api/responses/{id}", "DELETE /api/responses/{id}",
                                       "POST /api/responses/{id}/license", "POST /api/responses/{id}/uploads",
                                       "POST /api/responses/{id}/uploads/{uid}/parts",
                                       "GET /api/responses/{id}/uploads/{uid}/parts",
                                       "POST /api/responses/{id}/uploads/{uid}/complete",
                                       "DELETE /api/responses/{id}/uploads/{uid}",
                                       "DELETE /api/responses/{id}/files/{fid}",
                                       "POST /api/responses/{id}/files/{fid}/inspect",
                                       "POST /api/responses/{id}/submit"]
# The request owner's routes: requests:create (ownership of the request is checked in code).
BOOTSTRAP_RESPONSES_RESEARCHER_ROUTES = ["GET /api/requests/{id}/responses", "POST /api/responses/{id}/received"]
# GET /api/responses/{id}, its analysis and photometry rows and the comment routes serve the observer and the request owner alike (and admins
# deleting comments): `authenticated` in the route map; the responses function decides.
BOOTSTRAP_RESPONSES_SHARED_ROUTES = ["GET /api/responses/{id}", "GET /api/responses/{id}/comments", "POST /api/responses/{id}/comments",
                                   "DELETE /api/responses/{id}/comments/{cid}", "GET /api/responses/{id}/analysis",
                                   "GET /api/responses/{id}/photometry"]
# Removing a response's files (§5) and re-running its analysis (frame-analysis.md §8): requests:moderate (admin).
BOOTSTRAP_RESPONSES_MODERATION_ROUTES = ["POST /api/responses/{id}/remove", "POST /api/responses/{id}/analysis/rerun"]
# Cognito groups (roles) the bootstrap creates, with their descriptions.
BOOTSTRAP_GROUPS = {
    "admin": "Administrators (full access to the admin API)",
    "researcher": "Approved researchers (added on approval of a researcher application)",
}
# Permissions the bootstrap creates (PERM#<name> / META), with their descriptions, and the
# roles each is granted to (ROLE#<group> / PERM#<name>). Order is the order of the writes.
BOOTSTRAP_PERMISSIONS = {
    "admin": "Full access to the admin API and UI",
    "usage:read": "Read site and app usage counts and Lambda metrics",
    "researcher": "Approved researcher (researcher features)",
    "researchers:review": "Review researcher applications and change resubmission terms",
    "observer": "Observer: records equipment and can be matched to requests",
    "requests:create": "Create, edit and publish science requests",
    "requests:moderate": "List and unpublish science requests (admin Requests tab)",
    "inbox:manage": "Read, triage and answer contact messages in the admin Inbox",
}
BOOTSTRAP_GRANTS = {
    "admin": ["admin"],
    "usage:read": ["admin"],
    "researcher": ["researcher"],
    "researchers:review": ["admin"],
    "observer": [],
    "requests:create": ["researcher"],
    "requests:moderate": ["admin"],
    "inbox:manage": ["admin"],
}
# Default grants (DEFAULTS / PERM#<name>): every signed-in user holds these
# (docs/design/equipment.md §2). Never `admin` or `authenticated`.
BOOTSTRAP_DEFAULTS = ["observer"]
# Role exclusions (ROLE#<group> / EXCL#<name>): members of the role never hold the
# permission, whatever grants it. Admins are neither observers nor researchers.
BOOTSTRAP_EXCLUSIONS = {
    "admin": ["observer", "researcher"],
}


def api_route_keys(prefix: str, api_yaml: Path | None = None) -> list[str]:
    """Route keys in api.yaml whose path starts with `prefix`."""
    text = (api_yaml or INFRA / "api.yaml").read_text()
    keys = re.findall(r"^\s*RouteKey:\s*(.+?)\s*$", text, re.M)
    return sorted({k for k in keys if k.split(" ", 1)[-1].startswith(prefix)})


def bootstrap_route_requirements(admin_routes: list[str]) -> dict[str, str]:
    """Route key -> the permission the bootstrap requires for it (docs/design/authorization.md §6)."""
    requirements = {r: "authenticated" for r in BOOTSTRAP_AUTHENTICATED_ROUTES}
    requirements.update({r: "authenticated" for r in BOOTSTRAP_RESEARCHER_ROUTES})
    requirements.update({r: "admin" for r in admin_routes})
    requirements.update({r: "usage:read" for r in BOOTSTRAP_USAGE_READ_ROUTES})
    requirements.update({r: "researchers:review" for r in BOOTSTRAP_REVIEW_ROUTES})
    requirements.update({r: "observer" for r in BOOTSTRAP_EQUIPMENT_ROUTES})
    requirements.update({r: "requests:create" for r in BOOTSTRAP_REQUESTS_ROUTES})
    requirements.update({r: "observer" for r in BOOTSTRAP_REQUESTS_OBSERVER_ROUTES})
    requirements.update({r: "authenticated" for r in BOOTSTRAP_REQUESTS_SHARED_ROUTES})
    requirements.update({r: "authenticated" for r in BOOTSTRAP_CONTACT_ROUTES})
    requirements.update({r: "authenticated" for r in BOOTSTRAP_COSTS_ROUTES})
    requirements.update({r: "observer" for r in BOOTSTRAP_RESPONSES_OBSERVER_ROUTES})
    requirements.update({r: "requests:create" for r in BOOTSTRAP_RESPONSES_RESEARCHER_ROUTES})
    requirements.update({r: "authenticated" for r in BOOTSTRAP_RESPONSES_SHARED_ROUTES})
    requirements.update({r: "requests:moderate" for r in BOOTSTRAP_RESPONSES_MODERATION_ROUTES})
    # After the admin routes: the Inbox routes require inbox:manage instead of admin (the floor adds admin).
    requirements.update({r: "inbox:manage" for r in BOOTSTRAP_INBOX_ROUTES})
    return requirements


def bootstrap_authz_items(at: str, admin_routes: list[str], actor: str = BOOTSTRAP_ACTOR) -> list[dict]:
    """The AuthzTable items (DynamoDB JSON) the bootstrap puts if absent: permissions, their
    grants to roles, default grants, role exclusions, and route requirements.
    local-infra/seed.py writes the same items."""
    def s(v: str) -> dict:
        return {"S": v}

    granted = {"grantedAt": s(at), "grantedBy": s(actor)}
    items = []
    for perm, description in BOOTSTRAP_PERMISSIONS.items():
        items.append({"pk": s(f"PERM#{perm}"), "sk": s("META"), "description": s(description),
                      "createdAt": s(at), "createdBy": s(actor)})
        for role in BOOTSTRAP_GRANTS[perm]:
            items.append({"pk": s(f"ROLE#{role}"), "sk": s(f"PERM#{perm}"), **granted})
    # No grantedBy on defaults: the admin API writes none either (who is in the audit log).
    for perm in BOOTSTRAP_DEFAULTS:
        items.append({"pk": s("DEFAULTS"), "sk": s(f"PERM#{perm}"), "grantedAt": s(at)})
    for role, perms in BOOTSTRAP_EXCLUSIONS.items():
        for perm in perms:
            items.append({"pk": s(f"ROLE#{role}"), "sk": s(f"EXCL#{perm}"),
                          "createdAt": s(at), "createdBy": s(actor)})
    for route, permission in bootstrap_route_requirements(admin_routes).items():
        items.append({"pk": s(f"ROUTE#{route}"), "sk": s("META"), "permissions": {"SS": [permission]},
                      "updatedAt": s(at), "updatedBy": s(actor)})
    return with_uses(items)


def permission_uses(items: list[dict]) -> dict[str, int]:
    """Permission -> its number of uses (docs/design/authorization.md §5): role grants
    (ROLE#<role> / PERM#<name>), direct grants (USER#<sub> / PERM#<name>), default grants
    (DEFAULTS / PERM#<name>), role exclusions (ROLE#<role> / EXCL#<name>) and route
    requirements (ROUTE#<key> / META naming it). `authenticated` is never counted."""
    counts: dict[str, int] = {}
    for item in items:
        pk, sk = item["pk"]["S"], item["sk"]["S"]
        if (pk.startswith(("ROLE#", "USER#")) or pk == "DEFAULTS") and sk.startswith("PERM#"):
            names = [sk[len("PERM#"):]]
        elif pk.startswith("ROLE#") and sk.startswith("EXCL#"):
            names = [sk[len("EXCL#"):]]
        elif pk.startswith("ROUTE#") and sk == "META":
            names = item.get("permissions", {}).get("SS", [])
        else:
            continue
        for name in names:
            if name != "authenticated":
                counts[name] = counts.get(name, 0) + 1
    return counts


def with_uses(items: list[dict]) -> list[dict]:
    """The items, each PERM#<name> / META carrying the uses the other items give it:
    right for a fresh table. On an existing one, put_if_absent keeps what is there, so
    the back-fill (backfill_uses) runs afterwards."""
    counts = permission_uses(items)
    return [{**i, "uses": {"N": str(counts.get(i["pk"]["S"][len("PERM#"):], 0))}}
            if i["pk"]["S"].startswith("PERM#") and i["sk"]["S"] == "META" else i
            for i in items]


def backfill_uses(scan_permissions, scan_uses, set_uses, attempts: int = 5) -> dict[str, int]:
    """Sets each permission's `uses` to its count, from consistent reads of the table.

    scan_permissions() -> {name: current uses or None}; scan_uses() -> the grant and route
    items; set_uses(name, count, expected) -> False if `uses` is no longer `expected` (an
    admin change moved it meanwhile). The permissions are read before the uses, and each
    write is conditional on what was read, so a change committed at any point is either
    counted or makes that permission be counted again. Returns the counts written."""
    written: dict[str, int] = {}
    for _ in range(attempts):
        current = scan_permissions()
        counts = permission_uses(scan_uses())
        retry = False
        for name, before in sorted(current.items()):
            count = counts.get(name, 0)
            if before == count:
                continue
            if set_uses(name, count, before):
                written[name] = count
            else:
                retry = True
        if not retry:
            return written
    raise DeployError(f"use counts kept changing during {attempts} attempts; run authz-uses again")


class DeployError(Exception):
    pass


def api_origin_versions(latest: str, sent: str | None, hosting_routes_api: bool) -> tuple[str, str]:
    """(OriginVerifyVersion, OriginVerifyPreviousVersion) for the api stack.

    The API accepts the latest secret and, while a rotation is under way, the one CloudFront still
    sends (`sent`, the hosting stack's OriginVerifyVersion). Refuses while CloudFront routes /api/*
    but sends no header yet: the API would then refuse every request until hosting is deployed.
    """
    if not sent:
        if hosting_routes_api:
            raise DeployError(
                "CloudFront does not send the origin header yet, so this API would refuse every request: "
                "run the hosting step before api (README, Origin secret: origin-secret hosting api)")
        return latest, ""
    return latest, "" if sent == latest else sent


def hosting_origin_version(latest: str, accepted: set[str] | None) -> str:
    """The OriginVerifyVersion CloudFront sends. `accepted` is the set of versions the api stack
    accepts, or None while it predates origin verification (it then ignores the header)."""
    if accepted is not None and latest not in accepted:
        raise DeployError(
            f"the API does not accept origin secret version {latest} yet (it accepts "
            f"{', '.join(sorted(accepted)) or 'none'}): run the api step first "
            "(README, Origin secret: origin-rotate runs origin-secret api hosting api)")
    return latest


class Deployer:
    def __init__(self, args: argparse.Namespace):
        self.args = args
        self.env = dict(os.environ, AWS_PROFILE=args.profile)
        # Preview modes leave stacks unchanged, so later steps may find missing outputs.
        self.preview = args.dry_run or args.review
        self._sandbox_checked = False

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
        try:
            result = subprocess.run(cmd, cwd=ROOT, env=self.env, capture_output=True, text=True)
        except OSError:
            return None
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

    def stack_parameter(self, step: str, key: str, region: str = REGION) -> str | None:
        """A stack's current parameter value (read-only); None if the stack or parameter is absent or empty."""
        return self.query([
            "aws", "cloudformation", "describe-stacks", "--region", region,
            "--stack-name", STACKS[step],
            "--query", f"Stacks[0].Parameters[?ParameterKey=='{key}'].ParameterValue",
            "--output", "text",
        ])

    def origin_verify_version(self) -> str | None:
        """The origin secret's latest version (the value itself is never read or printed)."""
        value = self.query(["aws", "ssm", "describe-parameters", "--region", REGION,
                            "--parameter-filters", f"Key=Name,Values={ORIGIN_PARAMETER}",
                            "--query", "Parameters[0].Version", "--output", "text"])
        return value if value and value.isdigit() else None

    def require_origin_version(self) -> str:
        latest = self.origin_verify_version()
        if latest:
            return latest
        if self.args.dry_run:
            return "<origin-secret version>"
        raise DeployError(f"the SSM parameter {ORIGIN_PARAMETER} does not exist: run the origin-secret step first")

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
               region: str = REGION, capabilities: list[str] | None = None,
               s3_bucket: str | None = None) -> None:
        cmd = [
            "aws", "cloudformation", "deploy", "--region", region,
            "--stack-name", STACKS[step],
            "--template-file", str(template.relative_to(ROOT)),
        ]
        if s3_bucket:
            # Templates over 51,200 bytes must be staged in S3 before deploying.
            cmd += ["--s3-bucket", s3_bucket, "--s3-prefix", f"templates/{step}"]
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
            # The origin header (docs/design/authorization.md §13): only a version the API accepts.
            current = self.stack_parameter("api", "OriginVerifyVersion")
            accepted = {v for v in (current, self.stack_parameter("api", "OriginVerifyPreviousVersion")) if v}
            version = hosting_origin_version(self.require_origin_version(), accepted if current else None)
            params.append(f"OriginVerifyVersion={version}")
            print(f"CloudFront sends origin secret version {version}.")
        else:
            print("API stack not found: /api/* routing and the origin header are left unchanged.")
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
            self.warn_if_sandbox()
            if status and status.get("verified"):
                return True
            if not wait or time.monotonic() >= deadline:
                return False
            time.sleep(30)

    def warn_if_sandbox(self) -> None:
        if self._sandbox_checked:
            return
        self._sandbox_checked = True
        raw = self.query(["aws", "sesv2", "get-account", "--region", REGION,
                          "--query", "ProductionAccessEnabled", "--output", "json"])
        if raw and raw.strip() == "false":
            print("WARNING: SES is in the sandbox: email/password sign-ups get no "
                  "verification code until production access is granted "
                  "(infrastructure/README.md, SES production access).", flush=True)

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
        # Always pass the notice version: 'cloudformation deploy' otherwise keeps the
        # stack's previous value, and the API refuses applications made under any other version.
        params = [f"ResearcherNoticeVersion={researcher_notice_version()}"]
        # Origin header (docs/design/authorization.md §13): the latest secret, plus the one CloudFront
        # still sends while a rotation is under way. Always passed, so a finished rotation clears it.
        hosting_routes_api = bool(self.stack_parameter("hosting", "ApiOriginDomainName"))
        current, previous = api_origin_versions(self.require_origin_version(),
                                                self.stack_parameter("hosting", "OriginVerifyVersion"),
                                                hosting_routes_api)
        params += [f"OriginVerifyVersion={current}", f"OriginVerifyPreviousVersion={previous}"]
        print(f"The API accepts origin secret version {current}" + (f" and {previous}." if previous else "."))
        if self.args.authorizer_cache_seconds is not None:
            params.append(f"AuthorizerCacheSeconds={self.args.authorizer_cache_seconds}")
        # Contact Inbox addresses (docs/design/contact-inbox.md §4): passed when given; otherwise the
        # stack keeps its previous values (empty on the first deploy: no notifications, no replies).
        if self.args.inbox_notify_address is not None:
            params.append(f"InboxNotifyAddress={self.args.inbox_notify_address}")
        if self.args.inbox_reply_to is not None:
            params.append(f"InboxReplyTo={self.args.inbox_reply_to}")
        # Frame analysis (docs/design/frame-analysis.md §6): ResponsesFunction may start this state
        # machine once the analysis stack exists; until then the parameter keeps its value (empty).
        state_machine = self.output("analysis", "StateMachineArn", required=False)
        if state_machine:
            params.append(f"AnalysisStateMachineArn={state_machine}")
        else:
            print("Analysis stack not found: AnalysisStateMachineArn is left unchanged.")
        self.deploy("api", ROOT / "api" / "dist" / "api.packaged.yaml", params or None,
                    capabilities=["CAPABILITY_IAM"], s3_bucket=bucket)
        if self.preview:
            self.print_checks("api", API_REVIEW_CHECKS)

    def step_origin_secret(self) -> None:
        """Write a new random origin secret as the next version of the SSM parameter. Stacks keep
        using the version they were deployed with until the api and hosting steps run (origin-rotate)."""
        self.heading("Origin secret (SSM parameter)")
        if self.args.review:
            raise DeployError("origin-secret has no change set; run it without --review")
        # 64 URL-safe characters. Written from a private temporary file, so the value is never on a
        # command line or printed; put-parameter prints only the new version.
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "origin-verify.json"
            if not self.args.dry_run:
                fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
                with os.fdopen(fd, "w") as f:
                    json.dump({"Name": ORIGIN_PARAMETER, "Type": "String", "Tier": "Standard", "Overwrite": True,
                               "Description": "Header CloudFront adds to API requests (docs/design/authorization.md section 13)",
                               "Value": secrets.token_urlsafe(48)}, f)
            self.run(["aws", "ssm", "put-parameter", "--region", REGION, "--cli-input-json", f"file://{path}",
                      "--query", "Version", "--output", "text"])
        print("New origin secret written. Run api hosting api (or the origin-rotate group) to start using it.")

    # -- frame analysis ------------------------------------------------

    def prefix_list(self, service: str) -> str:
        """The region's AWS-managed prefix list id for a gateway-endpoint service (read-only lookup)."""
        name = f"com.amazonaws.{REGION}.{service}"
        value = self.query(["aws", "ec2", "describe-managed-prefix-lists", "--region", REGION,
                            "--filters", f"Name=prefix-list-name,Values={name}",
                            "--query", "PrefixLists[0].PrefixListId", "--output", "text"])
        if not value or not value.startswith("pl-"):
            if self.preview:
                return f"<prefix list {name}>"
            raise DeployError(f"no managed prefix list {name}; check the profile and region")
        return value

    def image_exists(self, tag: str) -> bool:
        """Whether the repository holds an image with this tag (read-only lookup)."""
        return self.query(["aws", "ecr", "describe-images", "--region", REGION,
                           "--repository-name", ANALYSIS_REPOSITORY, "--image-ids", f"imageTag={tag}",
                           "--query", "imageDetails[0].imageDigest", "--output", "text"]) is not None

    def step_analysis(self) -> None:
        self.heading("Frame analysis")
        params = [f"S3PrefixListId={self.prefix_list('s3')}",
                  f"DynamoDbPrefixListId={self.prefix_list('dynamodb')}"]
        tag = self.args.image_tag or git_head()
        if self.image_exists(tag):
            params.append(f"ImageTag={tag}")
        elif self.args.image_tag:
            raise DeployError(f"{ANALYSIS_REPOSITORY} has no image {tag}; run analysis-image first")
        else:
            # The first deploy creates the repository; analysis-image then pushes, and this step runs again.
            print(f"No image {tag[:12]} in {ANALYSIS_REPOSITORY}: ImageTag is left unchanged "
                  "(':unset' on the first deploy). Run analysis-image, then analysis again.")
        if self.args.operator_email is not None:
            params.append(f"OperatorEmail={self.args.operator_email}")
        self.deploy("analysis", INFRA / "analysis.yaml", params, capabilities=["CAPABILITY_IAM"])
        if self.preview:
            self.print_checks("analysis", ANALYSIS_REVIEW_CHECKS)

    def step_analysis_image(self) -> None:
        self.heading("Frame-analysis image")
        if not shutil.which("docker"):
            raise DeployError("docker is not on PATH")
        # Tags are immutable and name the commit, so the image must be built from that commit.
        dirty = subprocess.run(["git", "status", "--porcelain", "--", "analysis/"], cwd=ROOT,
                               capture_output=True, text=True, check=True).stdout.strip()
        if dirty:
            if not self.args.dry_run:
                raise DeployError("analysis/ has uncommitted changes; commit them first (the tag is the git SHA)")
            print("WARNING: analysis/ has uncommitted changes; a real run refuses.")
        tag = git_head()
        uri = self.output("analysis", "RepositoryUri")
        image = f"{uri}:{tag}"
        if not self.preview and self.image_exists(tag):
            print(f"{image} is already in the repository (tags are immutable): nothing to push.")
            return
        self.run(["docker", "build", "--platform", "linux/amd64", "--tag", image, "analysis/"])
        if self.args.review:
            print("\n(review: built locally, not pushed)")
            return
        registry = uri.split("/", 1)[0]
        self.docker_login(registry)
        self.run(["docker", "push", image])
        if not self.args.dry_run:
            print(f"\nPushed {image}. Run `deploy.py analysis` to use it.")

    def docker_login(self, registry: str) -> None:
        """`aws ecr get-login-password | docker login --password-stdin`, without printing the password."""
        get = ["aws", "ecr", "get-login-password", "--region", REGION]
        login = ["docker", "login", "--username", "AWS", "--password-stdin", registry]
        print(f"\n$ {shlex.join(get)} | {shlex.join(login)}", flush=True)
        if self.args.dry_run:
            print("  (dry run: not executed)")
            return
        password = subprocess.run(get, cwd=ROOT, env=self.env, capture_output=True, text=True)
        if password.returncode != 0:
            raise DeployError(f"get-login-password failed: {password.stderr.strip()}")
        result = subprocess.run(login, cwd=ROOT, env=self.env, input=password.stdout,
                                capture_output=True, text=True)
        if result.returncode != 0:
            raise DeployError(f"docker login failed: {result.stderr.strip()}")
        print("  logged in")

    def print_checks(self, step: str, checks: list[str]) -> None:
        """What to look for in the change set before executing it (README lists the same)."""
        where = "the change set in the CloudFormation console" if self.args.review else "the change set"
        print(f"\nBefore executing {STACKS[step]}, check in {where}:")
        for check in checks:
            print(f"  - {check}")


    # -- authz-bootstrap -------------------------------------------------

    def capture(self, cmd: list[str]) -> subprocess.CompletedProcess:
        """Run a read-only AWS CLI command quietly, keeping its exit code and stderr."""
        return subprocess.run(cmd, cwd=ROOT, env=self.env, capture_output=True, text=True)

    def put_if_absent(self, table: str, item: dict) -> None:
        """put-item that never overwrites an existing item."""
        cmd = ["aws", "dynamodb", "put-item", "--region", REGION, "--table-name", table,
               "--item", json.dumps(item), "--condition-expression", "attribute_not_exists(pk)"]
        print(f"\n$ {shlex.join(cmd)}", flush=True)
        if self.args.dry_run:
            print("  (dry run: not executed)")
            return
        result = self.capture(cmd)
        if result.returncode == 0:
            print("  created")
        elif "ConditionalCheckFailedException" in result.stderr:
            print("  already present: left as it is")
        else:
            raise DeployError(f"put-item failed: {result.stderr.strip()}")

    def api_routes(self, prefix: str) -> list[str]:
        """Route keys in api.yaml whose path starts with `prefix`."""
        return api_route_keys(prefix)

    def step_authz_bootstrap(self) -> None:
        self.heading("Authorization bootstrap")
        email = self.args.admin_email
        if self.args.review:
            raise DeployError("authz-bootstrap has no change sets; use --dry-run to preview it")
        if not email:
            raise DeployError("authz-bootstrap needs --admin-email")
        if '"' in email or "\\" in email:
            raise DeployError("--admin-email contains characters that are not allowed")
        table = self.output("api", "AuthzTableName")
        pool = self.output("identity", "UserPoolId")

        listing = self.capture([
            "aws", "cognito-idp", "list-users", "--region", REGION, "--user-pool-id", pool,
            "--filter", f'email = "{email}"', "--output", "json"])
        if listing.returncode != 0:
            raise DeployError(f"list-users failed: {listing.stderr.strip()}")
        users = json.loads(listing.stdout or "{}").get("Users", [])
        if not users:
            raise DeployError(
                f"no user with email {email} in the user pool. Register and confirm the "
                "account on the site first, enable an authenticator app (TOTP) in its "
                "profile, then run this step again.")
        if len(users) > 1:
            raise DeployError(f"{len(users)} users have the email {email}; refusing to guess")
        username = users[0]["Username"]
        sub = next((a["Value"] for a in users[0].get("Attributes", []) if a["Name"] == "sub"), None)
        if not sub:
            raise DeployError("the user has no sub attribute")

        detail = self.capture([
            "aws", "cognito-idp", "admin-get-user", "--region", REGION, "--user-pool-id", pool,
            "--username", username, "--output", "json"])
        if detail.returncode != 0:
            raise DeployError(f"admin-get-user failed: {detail.stderr.strip()}")
        if "SOFTWARE_TOKEN_MFA" not in json.loads(detail.stdout or "{}").get("UserMFASettingList", []):
            raise DeployError(
                f"{email} has no TOTP authenticator enabled, and admin requires MFA. Sign in "
                "to the site, set up an authenticator app in the profile, then run this step again.")

        now = datetime.now(timezone.utc)
        at = now.isoformat(timespec="milliseconds").replace("+00:00", "Z")

        for name, description in BOOTSTRAP_GROUPS.items():
            group = self.capture(["aws", "cognito-idp", "get-group", "--region", REGION,
                                  "--user-pool-id", pool, "--group-name", name])
            if group.returncode == 0:
                print(f"Cognito group {name} exists.")
            elif "ResourceNotFoundException" in group.stderr:
                self.run(["aws", "cognito-idp", "create-group", "--region", REGION,
                          "--user-pool-id", pool, "--group-name", name,
                          "--description", description])
            else:
                raise DeployError(f"get-group failed: {group.stderr.strip()}")

        def s(v: str) -> dict:
            return {"S": v}

        for item in bootstrap_authz_items(at, self.api_routes("/api/admin/")):
            self.put_if_absent(table, item)

        self.run(["aws", "cognito-idp", "admin-add-user-to-group", "--region", REGION,
                  "--user-pool-id", pool, "--username", username, "--group-name", "admin"])
        # Epoch SECONDS: the authorizer compares it with the token's `iat`, as the admin
        # API's tokensValidAfter does (api/src/handlers/admin.ts). Milliseconds here
        # would make every token look stale forever.
        self.run(["aws", "dynamodb", "update-item", "--region", REGION, "--table-name", table,
                  "--key", json.dumps({"pk": s(f"USER#{sub}"), "sk": s("META")}),
                  "--update-expression", "SET tokensValidAfter = :t",
                  "--expression-attribute-values",
                  json.dumps({":t": {"N": str(int(now.timestamp()))}})])
        # The audit entry and the version bump go together, as AuthzStore.writeWithAudit does.
        audit = {"pk": s(f"AUDIT#{at[:7]}"), "sk": s(f"{at}#{uuid.uuid4()}"), "at": s(at),
                 "actorSub": s(BOOTSTRAP_ACTOR), "action": s("bootstrap"),
                 "target": s(f"user:{sub}"), "targetSub": s(sub)}
        self.run(["aws", "dynamodb", "transact-write-items", "--region", REGION,
                  "--transact-items", json.dumps([
                      {"Put": {"TableName": table, "Item": audit,
                               "ConditionExpression": "attribute_not_exists(pk)"}},
                      {"Update": {"TableName": table,
                                  "Key": {"pk": s("CONFIG"), "sk": s("VERSION")},
                                  "UpdateExpression": "ADD #v :one",
                                  "ExpressionAttributeNames": {"#v": "version"},
                                  "ExpressionAttributeValues": {":one": {"N": "1"}}}}])])
        # Grants put just now into an existing table are not in its counts yet.
        self.backfill_uses(table)
        print(f"\nDone: {email} is an admin. Their next API call picks up the new group.")

    # -- authz-uses ------------------------------------------------------

    def scan(self, table: str, filter_expression: str, projection: str, names: dict, values: dict) -> list[dict]:
        """A strongly consistent scan (read-only; the CLI follows every page)."""
        result = self.capture([
            "aws", "dynamodb", "scan", "--region", REGION, "--table-name", table, "--consistent-read",
            "--filter-expression", filter_expression, "--projection-expression", projection,
            "--expression-attribute-names", json.dumps(names),
            "--expression-attribute-values", json.dumps(values), "--output", "json"])
        if result.returncode != 0:
            raise DeployError(f"scan failed: {result.stderr.strip()}")
        return json.loads(result.stdout or "{}").get("Items", [])

    def backfill_uses(self, table: str) -> None:
        """Recounts every permission's `uses` (docs/design/authorization.md §5)."""
        if self.args.dry_run:
            print("\nWould recount each permission's uses in", table,
                  "(consistent scans, then a conditional update-item per changed count).")
            print("  (dry run: not executed)")
            return

        def scan_permissions() -> dict[str, int | None]:
            items = self.scan(table, "sk = :meta AND begins_with(pk, :perm)", "pk, #uses",
                              {"#uses": "uses"}, {":meta": {"S": "META"}, ":perm": {"S": "PERM#"}})
            return {i["pk"]["S"][len("PERM#"):]: int(i["uses"]["N"]) if "uses" in i else None for i in items}

        def scan_uses() -> list[dict]:
            return self.scan(
                table,
                "(begins_with(sk, :perm) AND (begins_with(pk, :role) OR begins_with(pk, :user) OR pk = :defaults))"
                " OR (begins_with(sk, :excl) AND begins_with(pk, :role))"
                " OR (sk = :meta AND begins_with(pk, :route))",
                "pk, sk, #p", {"#p": "permissions"},
                {":perm": {"S": "PERM#"}, ":role": {"S": "ROLE#"}, ":user": {"S": "USER#"},
                 ":defaults": {"S": "DEFAULTS"}, ":excl": {"S": "EXCL#"},
                 ":meta": {"S": "META"}, ":route": {"S": "ROUTE#"}})

        def set_uses(name: str, count: int, expected: int | None) -> bool:
            values = {":n": {"N": str(count)}}
            if expected is None:
                condition = "attribute_exists(pk) AND attribute_not_exists(#uses)"
            else:
                condition = "attribute_exists(pk) AND #uses = :before"
                values[":before"] = {"N": str(expected)}
            cmd = ["aws", "dynamodb", "update-item", "--region", REGION, "--table-name", table,
                   "--key", json.dumps({"pk": {"S": f"PERM#{name}"}, "sk": {"S": "META"}}),
                   "--update-expression", "SET #uses = :n", "--condition-expression", condition,
                   "--expression-attribute-names", json.dumps({"#uses": "uses"}),
                   "--expression-attribute-values", json.dumps(values)]
            print(f"\n$ {shlex.join(cmd)}", flush=True)
            result = self.capture(cmd)
            if result.returncode == 0:
                print(f"  {name}: {expected if expected is not None else 'no count'} -> {count}")
                return True
            if "ConditionalCheckFailedException" in result.stderr:
                print(f"  {name} changed meanwhile: counting again")
                return False
            raise DeployError(f"update-item failed: {result.stderr.strip()}")

        written = backfill_uses(scan_permissions, scan_uses, set_uses)
        print(f"\nUse counts: {len(written)} corrected" if written else "\nUse counts: all correct")

    def step_authz_uses(self) -> None:
        self.heading("Authorization use counts")
        if self.args.review:
            raise DeployError("authz-uses has no change sets; use --dry-run to preview it")
        self.backfill_uses(self.output("api", "AuthzTableName"))

    # -- costs-fetch -----------------------------------------------------

    def step_costs_fetch(self) -> None:
        """Invoke the costs fetch once (docs/design/platform-costs.md §3), e.g. right after the
        api deploy instead of waiting for 07:00 UTC. It prints only counts; the snapshot is in
        CostsTable."""
        self.heading("Platform costs fetch")
        if self.args.review:
            raise DeployError("costs-fetch has no change sets; use --dry-run to preview it")
        function = self.output("api", "CostsFetchFunctionName")
        out = ROOT / "build" / "costs-fetch.json"
        if not self.args.dry_run:
            out.parent.mkdir(parents=True, exist_ok=True)
        self.run(["aws", "lambda", "invoke", "--region", REGION, "--function-name", function,
                  "--cli-binary-format", "raw-in-base64-out", "--payload", "{}", str(out.relative_to(ROOT))])
        if not self.args.dry_run:
            result = out.read_text()
            print(f"  result: {result}")
            if '"ok":true' not in result.replace(" ", ""):
                raise DeployError("the fetch failed; see /observatorygrid/api/costs-fetch in CloudWatch Logs "
                                  "(Cost Explorer must be enabled on the account first)")


ANALYSIS_REPOSITORY = "observatorygrid-analysis"


def git_head() -> str:
    """The checked-out commit (the analysis image's tag)."""
    return subprocess.run(["git", "rev-parse", "HEAD"], cwd=ROOT, capture_output=True, text=True,
                          check=True).stdout.strip()


def researcher_notice_version() -> str:
    """The Researcher Privacy Notice version the site ships (site/src/legal/researcherNotice.ts)."""
    source = (ROOT / "site" / "src" / "legal" / "researcherNotice.ts").read_text()
    match = re.search(r"RESEARCHER_NOTICE\b[^=]*=\s*\{\s*version:\s*'([^']+)'", source)
    if not match:
        raise DeployError("cannot find RESEARCHER_NOTICE.version in site/src/legal/researcherNotice.ts")
    return match.group(1)


def email_or_empty(value: str) -> str:
    """An email address (the template's AllowedPattern), or '' to clear it."""
    if value == "" or re.fullmatch(r"[^\s@]+@[^\s@]+\.[^\s@]+", value):
        return value
    raise argparse.ArgumentTypeError(f"not an email address: {value!r}")


def git_sha(value: str) -> str:
    """A full git SHA (the analysis image's tag)."""
    if re.fullmatch(r"[0-9a-f]{40}", value):
        return value
    raise argparse.ArgumentTypeError(f"not a full git SHA: {value!r}")


STEP_NAMES = ["lint", "certificate", "hosting", "site", "email", "email-status",
              "identity", "artifacts", "api", "authz-bootstrap", "authz-uses", "costs-fetch", "analysis", "analysis-image",
              "origin-secret"]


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
    api.add_argument("--inbox-notify-address", type=email_or_empty,
                     help="operations address emailed when a contact message arrives ('' for none)")
    api.add_argument("--inbox-reply-to", type=email_or_empty,
                     help="Reply-To of contact acknowledgements and admin replies ('' refuses replies)")

    an = p.add_argument_group("analysis and analysis-image steps")
    an.add_argument("--image-tag", type=git_sha,
                    help="analysis: the image (full git SHA) the tasks run (default: the checked-out commit's, if pushed)")
    an.add_argument("--operator-email", type=email_or_empty,
                    help="analysis: address subscribed to the operator alarm topic ('' removes it)")

    az = p.add_argument_group("authz-bootstrap step")
    az.add_argument("--admin-email", help="email of the (confirmed, MFA-enabled) user to make admin")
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
