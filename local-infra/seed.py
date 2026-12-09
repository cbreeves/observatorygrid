#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""Seed the local emulators with everything the app needs (docs/design/local-infra.md §6).

    local-infra/.venv/bin/python local-infra/seed.py [--flags on|off] [--gen DIR]
    python3 local-infra/seed.py --dry-run [--flags on|off]     print the plan; no AWS SDK, no network
    local-infra/.venv/bin/python local-infra/seed.py --metrics put 7 days of SYNTHETIC Lambda metrics (up.sh does)

Creates, if missing: the DynamoDB tables (tables.json), the Cognito user pool and its confidential
client, the client secret (Secrets Manager), the KMS keys and their aliases, the SES identity,
configuration set and contact list, an API Gateway HTTP API with every route (for GetRoutes); the
authorization seeds of infrastructure/deploy.py's authz-bootstrap plus the local reviewer role; every
declared feature flag on for everyone (--flags off writes none, so all stay off); and five users
(password Local-dev-1!) with their profiles, roles and researcher applications. Then it writes the
emulators' ids into the generated env.json and prints the users.

Idempotent: everything is looked up first and created only if absent, and every DynamoDB item is
written with attribute_not_exists (or if_not_exists), so a second run changes nothing except
CONFIG/VERSION. It can never reach AWS: a real run refuses to start unless guard.py passes (source
local-infra/env.sh first; up.sh does). boto3 comes with SAM CLI in local-infra/.venv.
"""
from __future__ import annotations

import argparse
import base64
import hashlib
import hmac
import importlib.util
import json
import math
import os
import re
import struct
import sys
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
DEFAULT_GEN = HERE / ".generated"


def _load(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


# The same bootstrap constants AWS gets, so local and AWS start from the same authorization data.
deploy = _load("og_deploy", ROOT / "infrastructure" / "deploy.py")
guard = _load("og_local_guard", HERE / "guard.py")

PASSWORD = "Local-dev-1!"
DOMAIN = "observatorygrid.test"  # reserved TLD: no real mailbox can receive anything (§5)
SEED_ACTOR = "local-seed"
POOL_NAME = "og-local"
CLIENT_NAME = "og-local-web"
SECRET_NAME = "og-local-client-secret"
API_NAME = "og-local"
AUTHORIZER_NAME = "jwe"

# The local role holding researchers:review without admin (§6).
REVIEWER_ROLE = "reviewer"
REVIEWER_ROLE_DESCRIPTION = "Reviewers of researcher applications (local seed)"
LOCAL_GROUPS = {**deploy.BOOTSTRAP_GROUPS, REVIEWER_ROLE: REVIEWER_ROLE_DESCRIPTION}
LOCAL_GRANTS = [(REVIEWER_ROLE, "researchers:review")]

# Users (§6). `application`: the researcher application seeded for them, if any.
USERS = [
    {"key": "admin", "email": f"admin@{DOMAIN}", "givenName": "Ada", "familyName": "Admin",
     "groups": ["admin"], "mfa": True, "application": None},
    {"key": "reviewer", "email": f"reviewer@{DOMAIN}", "givenName": "Rene", "familyName": "Reviewer",
     "groups": [REVIEWER_ROLE], "mfa": False, "application": None},
    {"key": "researcher", "email": f"researcher@{DOMAIN}", "givenName": "Rosa", "familyName": "Researcher",
     "groups": ["researcher"], "mfa": False, "application": "approved"},
    {"key": "applicant", "email": f"applicant@{DOMAIN}", "givenName": "Abel", "familyName": "Applicant",
     "groups": [], "mfa": False, "application": "pending"},
    {"key": "user", "email": f"user@{DOMAIN}", "givenName": "Uma", "familyName": "User",
     "groups": [], "mfa": False, "application": None},
]

# A form that passes validateApplication (api/src/lib/researcher-application.ts).
APPLICATION_FORM = {
    "institution": "Example Observatory (local seed)",
    "institutionKind": "observatory",
    "country": "NZ",
    "position": "research_staff",
    "links": ["https://example.org/local-seed"],
    "researchAreas": ["variable_stars", "exoplanets"],
    "nearTermGoals": ("Time-series photometry of short-period variable stars and exoplanet transits, "
                      "using shared telescope time from amateur observers in both hemispheres."),
    "longTermGoals": "A long-baseline survey of variable stars, with data shared openly with observers.",
    "observationKinds": ["time_series_photometry", "long_baseline_monitoring"],
}

# KMS keys, by the environment variable that names their alias (api.yaml JweKey, DataKey).
KMS_KEYS = {
    "JWE_KEY_ID": {"KeySpec": "RSA_2048", "KeyUsage": "ENCRYPT_DECRYPT", "Description": "JWE key (local)"},
    "DATA_KEY_ID": {"KeySpec": "SYMMETRIC_DEFAULT", "KeyUsage": "ENCRYPT_DECRYPT", "Description": "API data key (local)"},
}

# Mirrors identity.yaml's UserPool and UserPoolClient where the emulator supports it.
USER_POOL = {
    "PoolName": POOL_NAME,
    "UsernameAttributes": ["email"],
    "UsernameConfiguration": {"CaseSensitive": False},
    "AutoVerifiedAttributes": ["email"],
    "MfaConfiguration": "OFF",  # set to OPTIONAL with TOTP by SetUserPoolMfaConfig
    "Policies": {"PasswordPolicy": {"MinimumLength": 12, "RequireLowercase": True, "RequireUppercase": True,
                                    "RequireNumbers": True, "RequireSymbols": False}},
    "Schema": [{"Name": "given_name", "AttributeDataType": "String", "Mutable": True, "Required": False},
               {"Name": "family_name", "AttributeDataType": "String", "Mutable": True, "Required": False}],
}
USER_POOL_CLIENT = {
    "ClientName": CLIENT_NAME,
    "GenerateSecret": True,
    "ExplicitAuthFlows": ["ALLOW_ADMIN_USER_PASSWORD_AUTH", "ALLOW_REFRESH_TOKEN_AUTH"],
    "PreventUserExistenceErrors": "ENABLED",
    "EnableTokenRevocation": True,
    "AccessTokenValidity": 15, "IdTokenValidity": 15, "RefreshTokenValidity": 30,
    "TokenValidityUnits": {"AccessToken": "minutes", "IdToken": "minutes", "RefreshToken": "days"},
    "ReadAttributes": ["email", "email_verified", "given_name", "family_name"],
    "WriteAttributes": ["email", "given_name", "family_name"],
    "SupportedIdentityProviders": ["COGNITO"],  # social sign-in is not simulated (§2)
}


class SeedError(Exception):
    pass


# ------------------------------------------------------------------ inputs


def read_generated(gen: Path) -> dict:
    """tables.json, routes.json and env.json from generate.py."""
    out = {}
    for name in ("tables", "routes", "env"):
        path = gen / f"{name}.json"
        if not path.exists():
            raise SeedError(f"{path} is missing: run local-infra/generate.py first (up.sh does)")
        out[name] = json.loads(path.read_text())
    return out


def declared_flags() -> list[str]:
    """Flag names from the site's generated copy of the registry (api/scripts/gen-flag-names.mjs)."""
    text = (ROOT / "site" / "src" / "features" / "flags.ts").read_text()
    m = re.search(r"FLAG_NAMES\s*=\s*\[([^\]]*)\]", text)
    if not m:
        raise SeedError("FLAG_NAMES not found in site/src/features/flags.ts")
    return sorted(re.findall(r"'([^']+)'", m.group(1)))


def common_env(env: dict) -> dict:
    """The function-environment values shared by every function that has them."""
    merged = {}
    for variables in env.values():
        for k, v in variables.items():
            if merged.setdefault(k, v) != v and not k.startswith("AWS_"):
                raise SeedError(f"env.json: {k} differs between functions")
    return merged


# ------------------------------------------------------------------ the plan (pure; also --dry-run)


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def s(v: str) -> dict:
    return {"S": v}


def authz_items(at: str, admin_routes: list[str]) -> list[dict]:
    """deploy.py's bootstrap items, then the local roles' grants (all put if absent), with
    each permission's use count covering both (docs/design/authorization.md §5)."""
    items = deploy.bootstrap_authz_items(at, admin_routes, actor=SEED_ACTOR)
    for role, perm in LOCAL_GRANTS:
        items.append({"pk": s(f"ROLE#{role}"), "sk": s(f"PERM#{perm}"), "grantedAt": s(at), "grantedBy": s(SEED_ACTOR)})
    return deploy.with_uses(items)


def flag_items(at: str, flags: list[str], on: bool) -> list[dict]:
    """FLAG#<name> items: `everyone` for each declared flag, or none at all (absent reads as off)."""
    if not on:
        return []
    return [{"pk": s(f"FLAG#{f}"), "sk": s("META"), "state": s("everyone"), "updatedAt": s(at), "updatedBy": s(SEED_ACTOR)}
            for f in flags]


def profile_update(user: dict, sub: str, mfa_enabled: bool, at: str) -> dict:
    """The UpdateItem the auth function runs at sign-in (upsertProfileFromSignIn in
    api/src/lib/profiles.ts), without lastSignInAt: nobody has signed in yet."""
    return {
        "Key": {"sub": s(sub)},
        "UpdateExpression": (
            "SET email = :email, emailVerified = :verified, provider = :provider, mfaEnabled = :mfa, "
            "givenName = if_not_exists(givenName, :given), familyName = if_not_exists(familyName, :family), "
            "commsOptIn = if_not_exists(commsOptIn, :false), createdAt = if_not_exists(createdAt, :at), "
            "updatedAt = if_not_exists(updatedAt, :at)"),
        "ExpressionAttributeValues": {
            ":email": s(user["email"]), ":verified": {"BOOL": True}, ":provider": s("Cognito"),
            ":mfa": {"BOOL": mfa_enabled}, ":given": s(user["givenName"]), ":family": s(user["familyName"]),
            ":false": {"BOOL": False}, ":at": s(at)},
    }


def to_ddb(value):
    """A plain JSON value as a DynamoDB attribute value (lists as L, objects as M)."""
    if isinstance(value, bool):
        return {"BOOL": value}
    if isinstance(value, (int, float)):
        return {"N": str(value)}
    if isinstance(value, str):
        return {"S": value}
    if isinstance(value, list):
        return {"L": [to_ddb(v) for v in value]}
    if isinstance(value, dict):
        return {"M": {k: to_ddb(v) for k, v in value.items()}}
    raise SeedError(f"cannot store {value!r}")


def application_items(user: dict, sub: str, username: str, reviewer_sub: str, at: str, notice_version: str,
                      app_id: str) -> list[dict]:
    """ApplicationsTable items as the researcher routes write them (api/src/handlers/researcher.ts
    submit, api/src/lib/researcher-review.ts decide). Pending: the application and its OPEN marker.
    Approved: the application and the reviewer's decision record."""
    status = user["application"]
    pk = f"USER#{sub}"
    app_sk = f"APP#{at}#{app_id}"
    app = {"pk": pk, "sk": app_sk, "id": app_id, "sub": sub, "username": username, "status": status,
           "statusKey": status, "createdAt": at, "submittedAt": at, "updatedAt": at, "version": 1,
           "form": APPLICATION_FORM, "noticeVersion": notice_version, "noticeAcceptedAt": at,
           "name": f"{user['givenName']} {user['familyName']}"}
    if status == "pending":
        return [{k: to_ddb(v) for k, v in {"pk": pk, "sk": "OPEN", "applicationSk": app_sk, "at": at}.items()},
                {k: to_ddb(v) for k, v in app.items()}]
    if status == "approved":
        app["decidedAt"] = at
        decision = {"pk": pk, "sk": f"{app_sk}#D#{at}", "at": at, "version": 1, "decision": "approve",
                    "reviewerSub": reviewer_sub}
        return [{k: to_ddb(v) for k, v in app.items()}, {k: to_ddb(v) for k, v in decision.items()}]
    raise SeedError(f"unknown application status {status!r}")


def build_plan(generated: dict, flags: list[str], flags_on: bool, admin_routes: list[str], at: str) -> dict:
    """Everything the seed creates, as data. Per-user items are shown with placeholder subs."""
    env = common_env(generated["env"])
    placeholder = {u["key"]: f"<sub of {u['email']}>" for u in USERS}
    per_user = []
    for u in USERS:
        sub = placeholder[u["key"]]
        apps = (application_items(u, sub, f"<username of {u['email']}>", placeholder["reviewer"], at,
                                  env["RESEARCHER_NOTICE_VERSION"], "<application id>")
                if u["application"] else [])
        per_user.append({**u, "password": PASSWORD, "profile": profile_update(u, sub, u["mfa"], at), "applications": apps})
    return {
        "tables": generated["tables"],
        "userPool": USER_POOL,
        "userPoolClient": USER_POOL_CLIENT,
        "clientSecret": SECRET_NAME,
        "groups": LOCAL_GROUPS,
        "kms": {env[var]: spec for var, spec in KMS_KEYS.items()},
        "ses": {"identity": env["EMAIL_FROM"].rsplit("@", 1)[-1].rstrip(">"),
                "configurationSet": env["EMAIL_CONFIGURATION_SET"],
                "contactList": env["CONTACT_LIST"], "topic": env["CONTACT_TOPIC"]},
        "api": {"name": API_NAME, "routes": [{"routeKey": r["route"], "authorizer": r["authorizer"]} for r in generated["routes"]]},
        "authz": [{"table": env["AUTHZ_TABLE"], "item": i, "condition": "attribute_not_exists(pk)"}
                  for i in authz_items(at, admin_routes)],
        "flags": [{"table": env["AUTHZ_TABLE"], "item": i, "condition": "attribute_not_exists(pk)"}
                  for i in flag_items(at, flags, flags_on)],
        "users": per_user,
    }


def env_updates(env: dict, ids: dict) -> dict:
    """env.json with the emulators' ids filled in (they are random on every Moto start), including
    the pool id in COGNITO_JWKS_URI, and the KMS key ARNs in place of their aliases."""
    out = {}
    for fn, variables in env.items():
        v = dict(variables)
        for name, key in (("USER_POOL_ID", "userPoolId"), ("USER_POOL_CLIENT_ID", "clientId"),
                          ("USER_POOL_CLIENT_SECRET_ARN", "secretArn"), ("API_ID", "apiId")):
            if name in v:
                v[name] = ids[key]
        # As in AWS (!GetAtt <Key>.Arn): the JWE `kid` is the key id taken from this ARN (lib/kms.ts kidFor).
        for name in KMS_KEYS:
            if name in v and v[name] in ids.get("keyArns", {}):
                v[name] = ids["keyArns"][v[name]]
        if "COGNITO_JWKS_URI" in v:  # declared by generate.py for every function with USER_POOL_ID
            v["COGNITO_JWKS_URI"] = f"{v['AWS_ENDPOINT_URL_COGNITO_IDENTITY_PROVIDER']}/{ids['userPoolId']}/.well-known/jwks.json"
        out[fn] = v
    return out


# ------------------------------------------------------------------ synthetic Lambda metrics (--metrics)

METRIC_DAYS = 7
METRIC_BATCH = 1000  # MetricData entries per PutMetricData call
# (relative traffic, mean duration in ms, error rate) per function logical id; others use DEFAULT_PROFILE.
METRIC_PROFILES = {
    "AuthorizerFunction": (1.0, 12.0, 0.002), "ProfileFunction": (0.3, 45.0, 0.004),
    "AuthFunction": (0.12, 260.0, 0.01), "AdminFunction": (0.03, 120.0, 0.008),
    "UsageCollectFunction": (0.4, 18.0, 0.001), "UsageReadFunction": (0.02, 90.0, 0.003),
    "ResearcherFunction": (0.05, 70.0, 0.006),
}
DEFAULT_PROFILE = (0.05, 60.0, 0.005)


def _unit(function: str, minute: int, salt: int) -> float:
    """A deterministic pseudo-random number in [0, 1): the same data on every run."""
    h = hashlib.sha256(f"{function}:{minute}:{salt}".encode()).digest()
    return int.from_bytes(h[:4], "big") / 2**32


def synthetic_metrics(functions: list[str], end: datetime, days: int = METRIC_DAYS) -> list[dict]:
    """SYNTHETIC per-minute AWS/Lambda data for the Usage tab (nothing here was measured): invocations
    follow a daily curve (busiest in the evening UTC), durations scatter around a per-function mean,
    and a few minutes have errors. Minutes without invocations have no data points, as in CloudWatch."""
    end = end.replace(second=0, microsecond=0)
    start_minute = int(end.timestamp() // 60) - days * 24 * 60
    out = []
    for fn in sorted(functions):
        weight, mean_ms, error_rate = METRIC_PROFILES.get(fn, DEFAULT_PROFILE)
        dims = [{"Name": "FunctionName", "Value": fn}]
        for i in range(days * 24 * 60):
            minute = start_minute + i
            hour = (minute // 60) % 24
            curve = 0.55 + 0.45 * math.sin((hour - 14) / 24 * 2 * math.pi)  # peaks around 20:00 UTC
            n = int(weight * 6 * curve * (0.3 + 1.4 * _unit(fn, minute, 1)) + _unit(fn, minute, 2))
            if n <= 0:
                continue
            at = datetime.fromtimestamp(minute * 60, timezone.utc)
            durations = [mean_ms * (0.5 + 1.2 * _unit(fn, minute, 10 + k)) for k in range(min(n, 5))]
            errors = sum(1 for k in range(n) if _unit(fn, minute, 100 + k) < error_rate)
            out.append({"MetricName": "Invocations", "Dimensions": dims, "Timestamp": at, "Value": float(n), "Unit": "Count"})
            out.append({"MetricName": "Duration", "Dimensions": dims, "Timestamp": at, "Unit": "Milliseconds",
                        "StatisticValues": {"SampleCount": float(len(durations)), "Sum": sum(durations),
                                            "Minimum": min(durations), "Maximum": max(durations)}})
            out.append({"MetricName": "Errors", "Dimensions": dims, "Timestamp": at, "Value": float(errors), "Unit": "Count"})
    return out


def metric_functions(env: dict) -> list[str]:
    """Function names the Usage tab can ask for: every function (SAM local names a function by its
    logical id, which is what usage-read reports for itself) and the names in FUNCTION_NAMES."""
    names = set(env)
    for variables in env.values():
        try:
            names.update(v for v in json.loads(variables.get("FUNCTION_NAMES", "{}")).values() if isinstance(v, str))
        except (ValueError, AttributeError):
            pass
    return sorted(names)


# ------------------------------------------------------------------ helpers


def secret_hash(secret: str, username: str, client_id: str) -> str:
    return base64.b64encode(hmac.new(secret.encode(), (username + client_id).encode(), hashlib.sha256).digest()).decode()


def totp(secret_b32: str, at: float | None = None) -> str:
    """RFC 6238 (SHA-1, 30 s, 6 digits), as authenticator apps compute it."""
    key = base64.b32decode(secret_b32.upper() + "=" * (-len(secret_b32) % 8))
    counter = int((time.time() if at is None else at) // 30)
    digest = hmac.new(key, struct.pack(">Q", counter), hashlib.sha1).digest()
    offset = digest[-1] & 0x0F
    return f"{(struct.unpack('>I', digest[offset:offset + 4])[0] & 0x7FFFFFFF) % 1_000_000:06d}"


# ------------------------------------------------------------------ the real run


class Seeder:
    def __init__(self, plan: dict, generated: dict, gen: Path, at: str):
        import boto3  # noqa: PLC0415 (only for a real run; --dry-run and the tests need no SDK)

        def client(service: str, var: str):
            # Explicit endpoint as well as the environment variable: never a default AWS endpoint.
            return boto3.client(service, endpoint_url=os.environ[f"AWS_ENDPOINT_URL_{var}"], region_name=guard.REGION)

        self.ddb = client("dynamodb", "DYNAMODB")
        self.idp = client("cognito-idp", "COGNITO_IDENTITY_PROVIDER")
        self.sm = client("secretsmanager", "SECRETS_MANAGER")
        self.kms = client("kms", "KMS")
        self.ses = client("sesv2", "SESV2")
        self.apigw = client("apigatewayv2", "APIGATEWAYV2")
        self.plan, self.generated, self.gen, self.at = plan, generated, gen, at
        self.env = common_env(generated["env"])
        self.created: list[str] = []

    def note(self, what: str) -> None:
        self.created.append(what)

    @staticmethod
    def code(err) -> str:
        return err.response.get("Error", {}).get("Code", "")

    # -- tables
    def tables(self) -> None:
        existing = set(self.ddb.list_tables().get("TableNames", []))
        for name, spec in self.plan["tables"].items():
            if name in existing:
                continue
            attrs = {}
            for k in spec["keys"] + [k for g in spec["gsis"] for k in g["keys"]]:
                attrs[k["name"]] = k["type"]
            args = {"TableName": name, "BillingMode": "PAY_PER_REQUEST",
                    "AttributeDefinitions": [{"AttributeName": n, "AttributeType": t} for n, t in attrs.items()],
                    "KeySchema": [{"AttributeName": k["name"], "KeyType": k["keyType"]} for k in spec["keys"]]}
            if spec["gsis"]:
                args["GlobalSecondaryIndexes"] = [{
                    "IndexName": g["name"],
                    "KeySchema": [{"AttributeName": k["name"], "KeyType": k["keyType"]} for k in g["keys"]],
                    "Projection": {"ProjectionType": g["projection"],
                                   **({"NonKeyAttributes": g["nonKeyAttributes"]} if g["nonKeyAttributes"] else {})},
                } for g in spec["gsis"]]
            self.ddb.create_table(**args)
            if spec["ttlAttribute"]:
                self.ddb.update_time_to_live(TableName=name, TimeToLiveSpecification={"Enabled": True, "AttributeName": spec["ttlAttribute"]})
            self.note(f"table {name}")

    # -- Cognito, client secret
    def cognito(self) -> dict:
        pools = self.idp.list_user_pools(MaxResults=60)["UserPools"]
        pool = next((p["Id"] for p in pools if p["Name"] == POOL_NAME), None)
        if pool is None:
            pool = self.idp.create_user_pool(**USER_POOL)["UserPool"]["Id"]
            self.idp.set_user_pool_mfa_config(UserPoolId=pool, MfaConfiguration="OPTIONAL",
                                              SoftwareTokenMfaConfiguration={"Enabled": True})
            self.note(f"user pool {pool}")
        clients = self.idp.list_user_pool_clients(UserPoolId=pool, MaxResults=60)["UserPoolClients"]
        client_id = next((c["ClientId"] for c in clients if c["ClientName"] == CLIENT_NAME), None)
        if client_id is None:
            client_id = self.idp.create_user_pool_client(UserPoolId=pool, **USER_POOL_CLIENT)["UserPoolClient"]["ClientId"]
            self.note("user pool client")
        secret = self.idp.describe_user_pool_client(UserPoolId=pool, ClientId=client_id)["UserPoolClient"]["ClientSecret"]
        try:
            described = self.sm.describe_secret(SecretId=SECRET_NAME)
            arn = described["ARN"]
            if self.sm.get_secret_value(SecretId=arn)["SecretString"] != secret:
                self.sm.put_secret_value(SecretId=arn, SecretString=secret)
                self.note("client secret (updated)")
        except self.sm.exceptions.ResourceNotFoundException:
            arn = self.sm.create_secret(Name=SECRET_NAME, SecretString=secret)["ARN"]
            self.note("client secret")
        for name, description in self.plan["groups"].items():
            try:
                self.idp.get_group(UserPoolId=pool, GroupName=name)
            except self.idp.exceptions.ResourceNotFoundException:
                self.idp.create_group(UserPoolId=pool, GroupName=name, Description=description)
                self.note(f"group {name}")
        return {"userPoolId": pool, "clientId": client_id, "clientSecret": secret, "secretArn": arn}

    # -- KMS
    def kms_keys(self) -> dict:
        """Creates missing keys; returns alias -> key ARN."""
        aliases = {a["AliasName"]: a.get("TargetKeyId") for a in self.kms.list_aliases().get("Aliases", [])}
        arns = {}
        for alias, spec in self.plan["kms"].items():
            if aliases.get(alias):
                arns[alias] = self.kms.describe_key(KeyId=alias)["KeyMetadata"]["Arn"]
                continue
            meta = self.kms.create_key(**spec)["KeyMetadata"]
            self.kms.create_alias(AliasName=alias, TargetKeyId=meta["KeyId"])
            arns[alias] = meta["Arn"]
            self.note(f"KMS key {alias}")
        return arns

    # -- SES
    def ses_setup(self) -> None:
        spec = self.plan["ses"]
        from botocore.exceptions import ClientError  # noqa: PLC0415

        def ensure(what: str, fn, **kwargs):
            try:
                fn(**kwargs)
                self.note(what)
            except ClientError as err:
                if "AlreadyExists" not in self.code(err):  # Moto: ConfigurationSetAlreadyExistsException
                    raise

        ensure("SES configuration set", self.ses.create_configuration_set, ConfigurationSetName=spec["configurationSet"])
        identities = {i["IdentityName"] for i in self.ses.list_email_identities().get("EmailIdentities", [])}
        if spec["identity"] not in identities:
            ensure("SES identity", self.ses.create_email_identity, EmailIdentity=spec["identity"],
                   ConfigurationSetName=spec["configurationSet"])
        lists = {c["ContactListName"] for c in self.ses.list_contact_lists().get("ContactLists", [])}
        if spec["contactList"] not in lists:
            ensure("SES contact list", self.ses.create_contact_list, ContactListName=spec["contactList"],
                   Description="ObservatoryGrid users who have chosen to receive email (local).",
                   Topics=[{"TopicName": spec["topic"], "DisplayName": "ObservatoryGrid updates",
                            "Description": "News about ObservatoryGrid features and articles.",
                            "DefaultSubscriptionStatus": "OPT_OUT"}])

    # -- API Gateway (for the admin Routes tab)
    def api(self) -> str:
        apis = self.apigw.get_apis().get("Items", [])
        api_id = next((a["ApiId"] for a in apis if a["Name"] == API_NAME), None)
        if api_id is None:
            api_id = self.apigw.create_api(Name=API_NAME, ProtocolType="HTTP")["ApiId"]
            self.note(f"HTTP API {api_id}")
        existing, auth_id, token = set(), None, None
        while True:
            page = self.apigw.get_routes(ApiId=api_id, MaxResults="100", **({"NextToken": token} if token else {}))
            for r in page.get("Items", []):
                existing.add(r["RouteKey"])
                auth_id = auth_id or (r.get("AuthorizerId") if r.get("AuthorizationType") == "CUSTOM" else None)
            token = page.get("NextToken")
            if not token:
                break
        missing = [r for r in self.plan["api"]["routes"] if r["routeKey"] not in existing]
        # Moto has no GetAuthorizers: the authorizer's id is read from the routes that use it.
        if auth_id is None and any(r["authorizer"] for r in missing):
            auth_id = self.apigw.create_authorizer(
                ApiId=api_id, Name=AUTHORIZER_NAME, AuthorizerType="REQUEST", AuthorizerPayloadFormatVersion="2.0",
                EnableSimpleResponses=True, IdentitySource=["$request.header.Authorization"],
                AuthorizerUri=f"arn:aws:apigateway:{guard.REGION}:lambda:path/2015-03-31/functions/"
                              f"arn:aws:lambda:{guard.REGION}:111122223333:function:AuthorizerFunction/invocations",
            )["AuthorizerId"]
        added = 0
        for r in missing:
            extra = {"AuthorizationType": "CUSTOM", "AuthorizerId": auth_id} if r["authorizer"] else {"AuthorizationType": "NONE"}
            self.apigw.create_route(ApiId=api_id, RouteKey=r["routeKey"], **extra)
            added += 1
        if added:
            self.note(f"{added} API routes")
        return api_id

    # -- DynamoDB writes
    def put_if_absent(self, table: str, item: dict) -> bool:
        try:
            self.ddb.put_item(TableName=table, Item=item, ConditionExpression="attribute_not_exists(pk)")
            return True
        except self.ddb.exceptions.ConditionalCheckFailedException:
            return False

    def authz(self) -> None:
        written = sum(self.put_if_absent(w["table"], w["item"]) for w in self.plan["authz"] + self.plan["flags"])
        if written:
            self.note(f"{written} authorization and flag items")
        # Every cache (AuthzStore) reloads when the version moves.
        self.ddb.update_item(TableName=self.env["AUTHZ_TABLE"], Key={"pk": s("CONFIG"), "sk": s("VERSION")},
                             UpdateExpression="ADD #v :one", ExpressionAttributeNames={"#v": "version"},
                             ExpressionAttributeValues={":one": {"N": "1"}})

    # -- users
    def find_user(self, pool: str, email: str):
        users = self.idp.list_users(UserPoolId=pool, Filter=f'email = "{email}"')["Users"]
        return users[0] if users else None

    def users(self, ids: dict, state: dict) -> list[dict]:
        pool = ids["userPoolId"]
        done = []
        for u in USERS:
            user = self.find_user(pool, u["email"])
            if user is None:
                self.idp.admin_create_user(
                    UserPoolId=pool, Username=u["email"], MessageAction="SUPPRESS",
                    UserAttributes=[{"Name": "email", "Value": u["email"]}, {"Name": "email_verified", "Value": "true"},
                                    {"Name": "given_name", "Value": u["givenName"]},
                                    {"Name": "family_name", "Value": u["familyName"]}])
                self.idp.admin_set_user_password(UserPoolId=pool, Username=u["email"], Password=PASSWORD, Permanent=True)
                user = self.find_user(pool, u["email"])
                self.note(f"user {u['email']}")
            username = user["Username"]
            sub = next(a["Value"] for a in user["Attributes"] if a["Name"] == "sub")
            have = {g["GroupName"] for g in self.idp.admin_list_groups_for_user(UserPoolId=pool, Username=username)["Groups"]}
            for g in u["groups"]:
                if g not in have:
                    self.idp.admin_add_user_to_group(UserPoolId=pool, Username=username, GroupName=g)
            mfa = self.mfa(ids, u, username, state) if u["mfa"] else False
            self.ddb.update_item(TableName=self.env["PROFILE_TABLE"], **profile_update(u, sub, mfa, self.at))
            done.append({**u, "sub": sub, "username": username, "mfaEnabled": mfa})
        reviewer_sub = next(d["sub"] for d in done if d["key"] == "reviewer")
        for d in done:
            if d["application"]:
                self.application(d, reviewer_sub)
        return done

    def mfa(self, ids: dict, u: dict, username: str, state: dict) -> bool:
        """Real TOTP MFA (Moto runs the whole flow, design §2.2/§3). Moto gives every user the same
        secret; it is kept in .generated/seed-state.json so it can be shown again."""
        pool, client_id = ids["userPoolId"], ids["clientId"]
        detail = self.idp.admin_get_user(UserPoolId=pool, Username=username)
        if "SOFTWARE_TOKEN_MFA" in detail.get("UserMFASettingList", []):
            return True
        auth = self.idp.admin_initiate_auth(
            UserPoolId=pool, ClientId=client_id, AuthFlow="ADMIN_USER_PASSWORD_AUTH",
            AuthParameters={"USERNAME": u["email"], "PASSWORD": PASSWORD,
                            "SECRET_HASH": secret_hash(ids["clientSecret"], u["email"], client_id)})
        token = auth["AuthenticationResult"]["AccessToken"]
        secret = self.idp.associate_software_token(AccessToken=token)["SecretCode"]
        self.idp.verify_software_token(AccessToken=token, UserCode=totp(secret), FriendlyDeviceName="local seed")
        self.idp.admin_set_user_mfa_preference(UserPoolId=pool, Username=username,
                                               SoftwareTokenMfaSettings={"Enabled": True, "PreferredMfa": True})
        state["totpSecret"] = secret
        self.note(f"TOTP MFA for {u['email']}")
        return True

    def application(self, d: dict, reviewer_sub: str) -> None:
        table = self.env["APPLICATIONS_TABLE"]
        found = self.ddb.query(TableName=table, KeyConditionExpression="pk = :pk AND begins_with(sk, :app)",
                               ExpressionAttributeValues={":pk": s(f"USER#{d['sub']}"), ":app": s("APP#")}, Limit=1)
        if found.get("Items"):
            return
        items = application_items(d, d["sub"], d["username"], reviewer_sub, self.at,
                                  self.env["RESEARCHER_NOTICE_VERSION"], str(uuid.uuid4()))
        self.ddb.transact_write_items(TransactItems=[
            {"Put": {"TableName": table, "Item": i, "ConditionExpression": "attribute_not_exists(pk)"}} for i in items])
        self.note(f"{d['application']} application for {d['email']}")

    def metrics(self) -> str:
        """Put 7 days of synthetic Lambda metrics, unless they are there already (Moto starts empty)."""
        import boto3  # noqa: PLC0415

        cw = boto3.client("cloudwatch", endpoint_url=os.environ["AWS_ENDPOINT_URL_CLOUDWATCH"], region_name=guard.REGION)
        if cw.list_metrics(Namespace="AWS/Lambda", MetricName="Invocations").get("Metrics"):
            return "metrics already there"
        data = synthetic_metrics(metric_functions(self.generated["env"]), datetime.now(timezone.utc))
        for i in range(0, len(data), METRIC_BATCH):
            cw.put_metric_data(Namespace="AWS/Lambda", MetricData=data[i:i + METRIC_BATCH])
        return f"{len(data)} synthetic metric data points ({METRIC_DAYS} days, per minute)"

    def run(self) -> tuple[dict, list[dict], dict]:
        state_path = self.gen / "seed-state.json"
        state = json.loads(state_path.read_text()) if state_path.exists() else {}
        self.tables()
        ids = self.cognito()
        if state.get("userPoolId") != ids["userPoolId"]:
            state = {"userPoolId": ids["userPoolId"]}  # a new emulator start: nothing from before applies
        ids["keyArns"] = self.kms_keys()
        self.ses_setup()
        ids["apiId"] = self.api()
        self.authz()
        users = self.users(ids, state)
        state_path.write_text(json.dumps(state, indent=2) + "\n")
        env_path = self.gen / "env.json"
        env_path.write_text(json.dumps(env_updates(self.generated["env"], ids), indent=2, sort_keys=True) + "\n")
        return ids, users, state


def print_users(users: list[dict], state: dict) -> None:
    print("\nSeeded users (password for all: %s):" % PASSWORD)
    for u in users:
        roles = ", ".join(u["groups"]) or "-"
        notes = []
        if u.get("mfaEnabled"):
            notes.append("TOTP MFA on")
        if u["application"]:
            notes.append(f"{u['application']} researcher application")
        print(f"  {u['email']:<34} roles: {roles:<11} {'; '.join(notes)}")
    if state.get("totpSecret"):
        print(f"\nAdmin TOTP secret (the emulator gives every user the same one): {state['totpSecret']}")
        print("  add it to an authenticator app, or: python3 -c \"import sys; sys.path.insert(0, 'local-infra'); "
              "import seed; print(seed.totp(sys.argv[1]))\" " + state["totpSecret"])


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--flags", choices=["on", "off"], default="on",
                        help="on: every declared flag on for everyone (default); off: no flag states (all off)")
    parser.add_argument("--metrics", action="store_true",
                        help="only put the SYNTHETIC Lambda metrics (7 days, per minute) for the Usage tab, if absent")
    parser.add_argument("--dry-run", action="store_true", help="print what would be created; no SDK, no network")
    parser.add_argument("--gen", type=Path, default=DEFAULT_GEN, help="the generated files (default: local-infra/.generated)")
    args = parser.parse_args(argv)
    at = utc_now()
    try:
        generated = read_generated(args.gen)
        plan = build_plan(generated, declared_flags(), args.flags == "on", deploy.api_route_keys("/api/admin/"), at)
        if args.dry_run and args.metrics:
            names = metric_functions(generated["env"])
            data = synthetic_metrics(names, datetime.now(timezone.utc))
            print(f"would put {len(data)} synthetic metric data points for {', '.join(names)}")
            return 0
        if args.dry_run:
            print(json.dumps(plan, indent=2))
            return 0
        problems = guard.check_process_environment()
        if problems:
            print("seed.py: refusing to run, because this could reach AWS (source local-infra/env.sh):", file=sys.stderr)
            for p in problems:
                print(f"  - {p}", file=sys.stderr)
            return 1
        seeder = Seeder(plan, generated, args.gen, at)
        if args.metrics:
            print("seeded: " + seeder.metrics())
            return 0
        _, users, state = seeder.run()
    except SeedError as err:
        print(f"seed.py: error: {err}", file=sys.stderr)
        return 1
    print("seeded: " + (", ".join(seeder.created) if seeder.created else "nothing new (already seeded)"))
    env = common_env(generated["env"])
    if args.flags == "on" and env.get("RESEARCHER_NOTICE_VERSION", "").endswith("-draft"):
        print(f"note: the 'researchers' flag is on for everyone although RESEARCHER_NOTICE_VERSION is "
              f"{env['RESEARCHER_NOTICE_VERSION']}; the admin Features tab would not allow that (it is a local seed).")
    print_users(users, state)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
