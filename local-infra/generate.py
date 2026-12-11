#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""Generate the local-infra inputs from infrastructure/api.yaml and hosting.yaml.

    tools/.venv/bin/python local-infra/generate.py [--out DIR]     (default: local-infra/.generated)

Writes (docs/design/local-infra.md §4):
  template.yaml  SAM template: one AWS::Serverless::Function per AWS::Lambda::Function and one
                 AWS::Serverless::HttpApi with every route and its Lambda authorizer
  tables.json    every DynamoDB table's keys, GSIs and TTL, for seeding
  env.json       SAM per-function environment (emulator endpoints, local table names, ...)
  csp.json       the security headers from hosting.yaml, for the Vite dev server
  proxy.json     the origin header CloudFront adds to API requests (hosting.yaml), which the Vite
                 proxy adds in its place, with the local (non-secret) value the functions accept

Anything in api.yaml this script cannot translate is an error that names the resource: a resource
type or property it does not know is never skipped silently. Reads files only; never talks to AWS.
"""
import argparse
import json
import os
import platform
import re
import sys
from pathlib import Path

from cfnlint.decode.cfn_yaml import load as load_cfn_yaml

ROOT = Path(__file__).resolve().parents[1]
API_TEMPLATE = ROOT / "infrastructure" / "api.yaml"
HOSTING_TEMPLATE = ROOT / "infrastructure" / "hosting.yaml"
DEFAULT_OUT = Path(__file__).resolve().parent / ".generated"

REGION = "us-east-1"
# up.sh --https sets OG_LOCAL_HTTPS=1: the site is then served on https (the API checks Origin against this).
SITE_ORIGIN = ("https" if os.environ.get("OG_LOCAL_HTTPS") == "1" else "http") + "://localhost:5173"
# Stands in for the origin secret (docs/design/authorization.md §13), which in AWS is resolved from SSM.
# Not a secret: it only works against the local API. At least 32 characters (api/src/lib/origin.ts).
LOCAL_ORIGIN_VERIFY = "local-origin-verify-not-a-secret-0000"
DUMMY_ENV = {"AWS_ACCESS_KEY_ID": "local", "AWS_SECRET_ACCESS_KEY": "local", "AWS_REGION": REGION, "AWS_DEFAULT_REGION": REGION}

# Emulator endpoints as the Lambda containers see them (compose service names on the og-local network).
MOTO_SHIM = "http://moto-shim:5001"
ENDPOINTS = {
    "AWS_ENDPOINT_URL_DYNAMODB": MOTO_SHIM,
    "AWS_ENDPOINT_URL_COGNITO_IDENTITY_PROVIDER": MOTO_SHIM,
    "AWS_ENDPOINT_URL_SESV2": MOTO_SHIM,
    "AWS_ENDPOINT_URL_CLOUDWATCH": MOTO_SHIM,
    "AWS_ENDPOINT_URL_APIGATEWAYV2": MOTO_SHIM,
    "AWS_ENDPOINT_URL_SECRETS_MANAGER": MOTO_SHIM,
    "AWS_ENDPOINT_URL_KMS": "http://local-kms:8080",
}

# Values of the stack exports api.yaml imports. The ids Moto creates are random on every start, so
# local-infra/seed.py rewrites the user pool ids, the secret ARN and the API id in env.json.
LOCAL_IMPORTS = {
    "observatorygrid-user-pool-id": "us-east-1_localpoolplaceholder",
    "observatorygrid-user-pool-client-id": "localclientplaceholder",
    "observatorygrid-user-pool-client-secret-arn": "arn:aws:secretsmanager:us-east-1:111122223333:secret:og-local-client-secret",
    "observatorygrid-cognito-domain": "localhost",
    "observatorygrid-email-contact-list": "og-local",
    "observatorygrid-email-updates-topic": "updates",
    "observatorygrid-email-from": "ObservatoryGrid <noreply@observatorygrid.test>",
    "observatorygrid-email-configuration-set": "og-local",
    "observatorygrid-email-identity-arn": "arn:aws:ses:us-east-1:111122223333:identity/observatorygrid.test",
}
HOST_ARCHITECTURE = "arm64" if platform.machine().lower() in ("arm64", "aarch64") else "x86_64"
LOCAL_API_ID = "local-api"

# Resource types that exist only in AWS (permissions, logging): nothing to run locally.
IGNORED_TYPES = {
    "AWS::IAM::Role": "IAM is not evaluated by the emulators (design §2)",
    "AWS::IAM::Policy": "IAM is not evaluated by the emulators (design §2)",
    # The observations bucket (T-071). No S3 emulator runs yet: the placeholder response functions never
    # reach it; the responses API (T-072) adds one when uploads need it. Its environment still names it.
    "AWS::S3::Bucket": "no S3 emulator yet (the observations bucket is unused until T-072)",
    "AWS::S3::BucketPolicy": "bucket policies are not evaluated locally",
    "AWS::Logs::LogGroup": "logs go to the console",
    "AWS::Lambda::Permission": "SAM wires the invocation itself",
    "AWS::ApiGatewayV2::Stage": "throttling, access logs and caching are not simulated (design §2)",
    "AWS::Events::Rule": "schedules do not run locally; invoke the function with a scheduled event by hand",
}

# Allowed properties per translated type. An unknown property is an error, not a skip.
FUNCTION_PROPS = {"Description", "Runtime", "Architectures", "Handler", "Code", "MemorySize", "Timeout", "Role", "LoggingConfig", "Environment"}
TABLE_PROPS = {"BillingMode", "AttributeDefinitions", "KeySchema", "GlobalSecondaryIndexes", "SSESpecification",
               "PointInTimeRecoverySpecification", "TimeToLiveSpecification", "DeletionProtectionEnabled"}
KEY_PROPS = {"Description", "EnableKeyRotation", "PendingWindowInDays", "KeyPolicy", "KeySpec", "KeyUsage"}
ALIAS_PROPS = {"AliasName", "TargetKeyId"}
API_PROPS = {"Name", "ProtocolType"}
INTEGRATION_PROPS = {"ApiId", "IntegrationType", "IntegrationUri", "PayloadFormatVersion", "TimeoutInMillis"}
AUTHORIZER_PROPS = {"ApiId", "Name", "AuthorizerType", "AuthorizerPayloadFormatVersion", "EnableSimpleResponses",
                    "IdentitySource", "AuthorizerResultTtlInSeconds", "AuthorizerUri"}
ROUTE_PROPS = {"ApiId", "RouteKey", "Target", "AuthorizationType", "AuthorizerId"}
RESPONSE_HEADERS_PROPS = {"Name", "Comment", "SecurityHeadersConfig"}


class GenerateError(Exception):
    """A template feature the generator cannot translate."""


def fail(logical_id: str, message: str):
    raise GenerateError(f"{logical_id}: {message}")


def check_props(logical_id: str, rtype: str, props: dict, allowed: set) -> None:
    unknown = sorted(set(props) - allowed)
    if unknown:
        fail(logical_id, f"{rtype} property not supported by local-infra/generate.py: {', '.join(unknown)}")


def load_template(path: Path) -> dict:
    return load_cfn_yaml(str(path))


# ------------------------------------------------------------------ intrinsic functions


class Resolver:
    """Resolves the intrinsics api.yaml uses in function environments to local values."""

    def __init__(self, template: dict):
        self.resources = template["Resources"]
        self.params = {k: v.get("Default") for k, v in template.get("Parameters", {}).items()}
        self.key_alias = {}  # KMS key logical id -> alias/name
        for lid, res in self.resources.items():
            if res["Type"] == "AWS::KMS::Alias":
                target = res["Properties"]["TargetKeyId"]
                self.key_alias[target["Ref"]] = res["Properties"]["AliasName"]
        self.tables = {lid for lid, r in self.resources.items() if r["Type"] == "AWS::DynamoDB::Table"}

    def table_name(self, logical_id: str) -> str:
        return f"og-local-{logical_id}"

    def ref(self, where: str, name: str) -> str:
        if name in self.params:
            return str(self.params[name])
        if name in self.tables:
            return self.table_name(name)
        res = self.resources.get(name)
        if res is None:
            fail(where, f"!Ref to unknown name {name}")
        if res["Type"] == "AWS::ApiGatewayV2::Api":
            return LOCAL_API_ID
        if res["Type"] == "AWS::Lambda::Function":
            return name  # the local function name is its logical id
        fail(where, f"!Ref {name} ({res['Type']}) has no local value")

    def getatt(self, where: str, target: str, attr: str) -> str:
        if attr == "Arn":
            res = self.resources.get(target)
            if res is not None and res["Type"] == "AWS::KMS::Key" and target in self.key_alias:
                return self.key_alias[target]  # local-kms resolves alias/... (design §2.2)
        fail(where, f"!GetAtt {target}.{attr} has no local value")

    def resolve(self, where: str, value):
        if isinstance(value, (str, int, float, bool)) or value is None:
            return value
        if isinstance(value, dict) and len(value) == 1:
            ((fn, arg),) = value.items()
            if fn == "Ref":
                return self.ref(where, arg)
            if fn == "Fn::GetAtt":
                target, attr = arg.split(".", 1) if isinstance(arg, str) else arg
                return self.getatt(where, target, attr)
            if fn == "Fn::ImportValue":
                name = self.resolve(where, arg)
                if name not in LOCAL_IMPORTS:
                    fail(where, f"!ImportValue {name} has no local value (add it to LOCAL_IMPORTS in local-infra/generate.py)")
                return LOCAL_IMPORTS[name]
            if fn == "Fn::Sub":
                return self.sub(where, arg)
        fail(where, f"unsupported value {value!r}")

    def sub(self, where: str, arg) -> str:
        text, extra = (arg, {}) if isinstance(arg, str) else (arg[0], arg[1])
        extra = {k: self.resolve(where, v) for k, v in extra.items()}

        def one(match):
            name = match.group(1)
            if name in extra:
                return str(extra[name])
            pseudo = {"AWS::Region": REGION, "AWS::AccountId": "111122223333", "AWS::Partition": "aws", "AWS::URLSuffix": "amazonaws.com"}
            if name in pseudo:
                return pseudo[name]
            if "." in name:
                target, attr = name.split(".", 1)
                return str(self.getatt(where, target, attr))
            return str(self.ref(where, name))

        return re.sub(r"\$\{([^}]+)\}", one, text)


# ------------------------------------------------------------------ translation


def tables_json(template: dict, resolver: Resolver) -> dict:
    out = {}
    for lid, res in template["Resources"].items():
        if res["Type"] != "AWS::DynamoDB::Table":
            continue
        p = res["Properties"]
        check_props(lid, res["Type"], p, TABLE_PROPS)
        attr_types = {a["AttributeName"]: a["AttributeType"] for a in p["AttributeDefinitions"]}

        def keys(schema):
            return [{"name": k["AttributeName"], "type": attr_types[k["AttributeName"]], "keyType": k["KeyType"]} for k in schema]

        gsis = []
        for g in p.get("GlobalSecondaryIndexes", []):
            proj = g["Projection"]
            gsis.append({
                "name": g["IndexName"],
                "keys": keys(g["KeySchema"]),
                "projection": proj["ProjectionType"],
                "nonKeyAttributes": list(proj.get("NonKeyAttributes", [])),
            })
        ttl = p.get("TimeToLiveSpecification")
        out[resolver.table_name(lid)] = {
            "logicalId": lid,
            "keys": keys(p["KeySchema"]),
            "gsis": gsis,
            "ttlAttribute": ttl["AttributeName"] if ttl and ttl.get("Enabled") else None,
        }
    return out


def jwks_uri(user_pool_id: str) -> str:
    """The user pool's JWKS as Moto serves it, seen from the Lambda containers."""
    return f"{ENDPOINTS['AWS_ENDPOINT_URL_COGNITO_IDENTITY_PROVIDER']}/{user_pool_id}/.well-known/jwks.json"


def functions(template: dict, resolver: Resolver) -> dict:
    """logical id -> {properties, env} for every Lambda function."""
    out = {}
    for lid, res in template["Resources"].items():
        if res["Type"] != "AWS::Lambda::Function":
            continue
        p = res["Properties"]
        check_props(lid, res["Type"], p, FUNCTION_PROPS)
        env = {}
        for name, value in p.get("Environment", {}).get("Variables", {}).items():
            if name == "SITE_ORIGIN":
                env[name] = SITE_ORIGIN
            elif name == "ORIGIN_VERIFY":
                env[name] = LOCAL_ORIGIN_VERIFY
            elif name == "ORIGIN_VERIFY_PREVIOUS":
                env[name] = ""
            else:
                env[name] = str(resolver.resolve(f"{lid}.Environment.{name}", value))
        if "USER_POOL_ID" in env:
            # Token verification reads the emulator's JWKS (lib/cognito.ts). SAM applies env.json only to
            # variables the template declares, so it is declared here; seed.py fills in the pool id.
            env["COGNITO_JWKS_URI"] = jwks_uri(env["USER_POOL_ID"])
        env.update(DUMMY_ENV)
        env.update(ENDPOINTS)
        out[lid] = {"properties": p, "env": env}
    return out


def function_resource(lid: str, spec: dict, out_dir: Path, events: dict) -> dict:
    p = spec["properties"]
    code = (API_TEMPLATE.parent / p["Code"]).resolve()
    props = {
        "CodeUri": os.path.relpath(code, out_dir),
        "Handler": p["Handler"],
        "Runtime": p["Runtime"],
        # The bundle is plain JavaScript, so any architecture runs it. The Lambda container runs on the
        # host's: an arm64 image needs qemu emulation, which a plain Docker install lacks.
        "Architectures": [HOST_ARCHITECTURE],
        "MemorySize": p["MemorySize"],
        "Timeout": p["Timeout"],
        "Description": p.get("Description", ""),
        "Environment": {"Variables": spec["env"]},
    }
    if events:
        props["Events"] = events
    return {"Type": "AWS::Serverless::Function", "Properties": props}


def api_parts(template: dict, funcs: dict):
    """Integrations, authorizer, routes -> (SAM HttpApi resource, {function id: events})."""
    res = template["Resources"]
    apis = [k for k, v in res.items() if v["Type"] == "AWS::ApiGatewayV2::Api"]
    if len(apis) != 1:
        fail("api.yaml", f"expected exactly one AWS::ApiGatewayV2::Api, found {len(apis)}")
    api_id = apis[0]
    check_props(api_id, "AWS::ApiGatewayV2::Api", res[api_id]["Properties"], API_PROPS)
    if res[api_id]["Properties"]["ProtocolType"] != "HTTP":
        fail(api_id, "only ProtocolType HTTP is supported")

    integrations = {}
    for lid, r in res.items():
        if r["Type"] != "AWS::ApiGatewayV2::Integration":
            continue
        p = r["Properties"]
        check_props(lid, r["Type"], p, INTEGRATION_PROPS)
        if p["IntegrationType"] != "AWS_PROXY" or p["PayloadFormatVersion"] != "2.0":
            fail(lid, "only AWS_PROXY integrations with PayloadFormatVersion 2.0 are supported")
        uri = p["IntegrationUri"]
        if not (isinstance(uri, dict) and "Fn::GetAtt" in uri):
            fail(lid, "IntegrationUri must be !GetAtt <Function>.Arn")
        target = uri["Fn::GetAtt"]
        target = target.split(".")[0] if isinstance(target, str) else target[0]
        if target not in funcs:
            fail(lid, f"IntegrationUri refers to {target}, which is not a Lambda function in the template")
        integrations[lid] = target

    authorizers = {}
    for lid, r in res.items():
        if r["Type"] != "AWS::ApiGatewayV2::Authorizer":
            continue
        p = r["Properties"]
        check_props(lid, r["Type"], p, AUTHORIZER_PROPS)
        if p["AuthorizerType"] != "REQUEST" or p["AuthorizerPayloadFormatVersion"] != "2.0" or not p.get("EnableSimpleResponses"):
            fail(lid, "only REQUEST authorizers with payload format 2.0 and simple responses are supported")
        headers = []
        for src in p["IdentitySource"]:
            m = re.fullmatch(r"\$request\.header\.([A-Za-z0-9-]+)", src)
            if not m:
                fail(lid, f"IdentitySource {src!r} is not supported (only $request.header.<Name>)")
            headers.append(m.group(1))
        uri = json.dumps(p["AuthorizerUri"])
        fn = next((f for f in funcs if f"{f}.Arn" in uri), None)
        if fn is None:
            fail(lid, "AuthorizerUri does not name a Lambda function in the template")
        authorizers[lid] = {"name": p["Name"], "function": fn, "headers": headers}

    events: dict = {}
    routes = []
    for lid, r in res.items():
        if r["Type"] != "AWS::ApiGatewayV2::Route":
            continue
        p = r["Properties"]
        check_props(lid, r["Type"], p, ROUTE_PROPS)
        m = re.fullmatch(r"(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|ANY) (/\S*)", p["RouteKey"])
        if not m:
            fail(lid, f"RouteKey {p['RouteKey']!r} is not '<METHOD> /path'")
        target = p["Target"]
        target_s = json.dumps(target)
        integ = next((i for i in integrations if f"integrations/${{{i}}}" in target_s), None)
        if integ is None:
            fail(lid, "Target does not name an integration in the template")
        auth_type = p.get("AuthorizationType", "NONE")
        event = {"Type": "HttpApi", "Properties": {"ApiId": {"Ref": api_id}, "Method": m.group(1), "Path": m.group(2)}}
        if auth_type == "CUSTOM":
            aid = p.get("AuthorizerId")
            aid = aid.get("Ref") if isinstance(aid, dict) else None
            if aid not in authorizers:
                fail(lid, "AuthorizerId must be !Ref to an authorizer in the template")
            event["Properties"]["Auth"] = {"Authorizer": authorizers[aid]["name"]}
        elif auth_type != "NONE":
            fail(lid, f"AuthorizationType {auth_type} is not supported")
        elif "AuthorizerId" in p:
            fail(lid, "AuthorizerId without AuthorizationType CUSTOM")
        events.setdefault(integrations[integ], {})[lid] = event
        routes.append({"logicalId": lid, "route": p["RouteKey"], "function": integrations[integ],
                       "authorizer": authorizers[aid]["name"] if auth_type == "CUSTOM" else None})

    sam_authorizers = {}
    for a in authorizers.values():
        sam_authorizers[a["name"]] = {
            "AuthorizerPayloadFormatVersion": "2.0",
            "EnableSimpleResponses": True,
            "FunctionArn": {"Fn::GetAtt": [a["function"], "Arn"]},
            "Identity": {"Headers": a["headers"]},
        }
    http_api = {"Type": "AWS::Serverless::HttpApi", "Properties": {"Auth": {"Authorizers": sam_authorizers}}}
    return api_id, http_api, events, routes


def csp_json(hosting: dict) -> dict:
    policies = [(k, v) for k, v in hosting["Resources"].items() if v["Type"] == "AWS::CloudFront::ResponseHeadersPolicy"]
    if len(policies) != 1:
        fail("hosting.yaml", f"expected exactly one AWS::CloudFront::ResponseHeadersPolicy, found {len(policies)}")
    lid, res = policies[0]
    check_props(lid, res["Type"], res["Properties"]["ResponseHeadersPolicyConfig"], RESPONSE_HEADERS_PROPS)
    sec = res["Properties"]["ResponseHeadersPolicyConfig"]["SecurityHeadersConfig"]
    headers = {}
    for key, value in sec.items():
        if key == "ContentSecurityPolicy":
            headers["Content-Security-Policy"] = " ".join(str(value["ContentSecurityPolicy"]).split())
        elif key == "ContentTypeOptions":
            headers["X-Content-Type-Options"] = "nosniff"
        elif key == "FrameOptions":
            headers["X-Frame-Options"] = value["FrameOption"]
        elif key == "ReferrerPolicy":
            headers["Referrer-Policy"] = value["ReferrerPolicy"]
        elif key == "XSSProtection":
            headers["X-XSS-Protection"] = ("1; mode=block" if value.get("ModeBlock") else "1") if value.get("Protection") else "0"
        elif key == "StrictTransportSecurity":
            continue  # browsers ignore HSTS over http://localhost
        else:
            fail(lid, f"SecurityHeadersConfig.{key} is not supported by local-infra/generate.py")
    return {"headers": headers}


def proxy_json(hosting: dict) -> dict:
    """The origin header(s) CloudFront adds to API requests, with their local values."""
    names = []

    def walk(node):
        if isinstance(node, dict):
            if "HeaderName" in node:
                names.append(str(node["HeaderName"]))
            for v in node.values():
                walk(v)
        elif isinstance(node, list):
            for v in node:
                walk(v)

    dists = [v for v in hosting["Resources"].values() if v["Type"] == "AWS::CloudFront::Distribution"]
    if len(dists) != 1:
        fail("hosting.yaml", f"expected exactly one AWS::CloudFront::Distribution, found {len(dists)}")
    walk(dists[0]["Properties"]["DistributionConfig"].get("Origins", []))
    if names != ["x-og-origin-verify"]:
        fail("hosting.yaml", f"expected the API origin's one custom header x-og-origin-verify, found {names}")
    return {"headers": {names[0]: LOCAL_ORIGIN_VERIFY}}


def generate(out_dir: Path) -> dict:
    """Build every output in memory (raises GenerateError) and return {filename: content}."""
    out_dir = Path(out_dir).resolve()
    template = load_template(API_TEMPLATE)
    for lid, res in template["Resources"].items():
        rtype = res["Type"]
        if rtype in ("AWS::KMS::Key", "AWS::KMS::Alias", "AWS::DynamoDB::Table", "AWS::Lambda::Function",
                     "AWS::ApiGatewayV2::Api", "AWS::ApiGatewayV2::Integration", "AWS::ApiGatewayV2::Authorizer",
                     "AWS::ApiGatewayV2::Route") or rtype in IGNORED_TYPES:
            if rtype == "AWS::KMS::Key":
                check_props(lid, rtype, res["Properties"], KEY_PROPS)
            elif rtype == "AWS::KMS::Alias":
                check_props(lid, rtype, res["Properties"], ALIAS_PROPS)
            continue
        fail(lid, f"resource type {rtype} is not supported by local-infra/generate.py")
    resolver = Resolver(template)
    tables = tables_json(template, resolver)
    funcs = functions(template, resolver)
    api_id, http_api, events, routes = api_parts(template, funcs)

    resources = {api_id: http_api}
    for lid, spec in funcs.items():
        resources[lid] = function_resource(lid, spec, out_dir, events.get(lid, {}))
    sam = {
        "AWSTemplateFormatVersion": "2010-09-09",
        "Transform": "AWS::Serverless-2016-10-31",
        "Description": "Generated by local-infra/generate.py from infrastructure/api.yaml. Do not edit.",
        "Resources": resources,
    }
    env = {lid: spec["env"] for lid, spec in funcs.items()}
    hosting = load_template(HOSTING_TEMPLATE)
    csp = csp_json(hosting)
    dump = lambda obj: json.dumps(obj, indent=2, sort_keys=True) + "\n"  # noqa: E731
    return {
        "template.yaml": json.dumps(sam, indent=2) + "\n",  # JSON is valid YAML, and has no quoting surprises
        "tables.json": dump(tables),
        "env.json": dump(env),
        "csp.json": dump(csp),
        "proxy.json": dump(proxy_json(hosting)),
        "routes.json": dump(routes),
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--out", type=Path, default=DEFAULT_OUT)
    args = parser.parse_args()
    try:
        files = generate(args.out)
    except GenerateError as err:
        print(f"generate.py: error: {err}", file=sys.stderr)
        return 1
    args.out.mkdir(parents=True, exist_ok=True)
    for name, content in files.items():
        (args.out / name).write_text(content)
    print(f"generated {', '.join(files)} in {args.out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
