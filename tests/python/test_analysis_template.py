# SPDX-License-Identifier: Apache-2.0
"""Tests of infrastructure/analysis.yaml (docs/design/frame-analysis.md §2 decision 5, §6;
CLAUDE.md rules 2 and 3): no '*' action or resource, no route to the internet, no inbound
rule on the tasks, the task and state-machine roles scoped to responses/* and REQ#
partitions, and the state machine's Spot/on-demand, timeout and failure paths. Also the
API stack's side: ResponsesFunction may start this state machine and nothing else."""
import unittest
from pathlib import Path

from cfnlint.decode import cfn_yaml

ROOT = Path(__file__).resolve().parents[2]
TEMPLATE = ROOT / "infrastructure" / "analysis.yaml"
API_TEMPLATE = ROOT / "infrastructure" / "api.yaml"

BUCKET_IMPORT = {"Fn::ImportValue": "observatorygrid-observations-bucket"}
TABLE_ARN = {"Fn::ImportValue": "observatorygrid-responses-table-arn"}
OBSERVATIONS_KEY = {"Fn::ImportValue": "observatorygrid-observations-key-arn"}
DATA_KEY = {"Fn::ImportValue": "observatorygrid-data-key-arn"}
RESPONSES_PREFIX = {"Fn::Sub": ["arn:${AWS::Partition}:s3:::${Bucket}/responses/*", {"Bucket": BUCKET_IMPORT}]}
LAYER_BUCKET = {"Fn::Sub": "arn:${AWS::Partition}:s3:::prod-${AWS::Region}-starport-layer-bucket/*"}
# The one approved '*' resource (CLAUDE.md rule 3; docs/design/frame-analysis.md §6): exactly these
# statements, nowhere else in the template.
AUTH_TOKEN_STATEMENTS = {("ExecutionRole.analysis-execution", "EcrAuthToken"),
                         ("EcrApiEndpoint.PolicyDocument", "EcrAuthToken")}

# Resource types that would give the VPC a way out.
INTERNET_TYPES = {"AWS::EC2::InternetGateway", "AWS::EC2::VPCGatewayAttachment", "AWS::EC2::NatGateway",
                  "AWS::EC2::EgressOnlyInternetGateway", "AWS::EC2::Route", "AWS::EC2::EIP",
                  "AWS::EC2::VPNGateway", "AWS::EC2::TransitGatewayAttachment", "AWS::EC2::VPCPeeringConnection",
                  "AWS::EC2::CarrierGateway"}


def as_list(value):
    return list(value) if isinstance(value, list) else [value]


def plain(value):
    """cfn-lint's node classes as plain dicts, lists and strings."""
    if isinstance(value, dict):
        return {str(k): plain(v) for k, v in value.items()}
    if isinstance(value, list):
        return [plain(v) for v in value]
    return str(value) if isinstance(value, str) else value


def load(path=TEMPLATE):
    return plain(cfn_yaml.load(str(path)))


def policy_documents(resources):
    """(where, document) for every IAM, endpoint, topic and trust policy in the template."""
    for lid, res in resources.items():
        props = res.get("Properties", {})
        for policy in props.get("Policies", []):
            yield f"{lid}.{policy['PolicyName']}", policy["PolicyDocument"]
        for key in ("PolicyDocument", "AssumeRolePolicyDocument"):
            if key in props:
                yield f"{lid}.{key}", props[key]


def role_statements(resources, role):
    props = resources[role]["Properties"]
    return {s["Sid"]: s for p in props["Policies"] for s in p["PolicyDocument"]["Statement"]}


class AnalysisTemplate(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.template = load()
        cls.resources = cls.template["Resources"]

    def of_type(self, rtype):
        return {lid: r for lid, r in self.resources.items() if r["Type"] == rtype}

    # ------------------------------------------------------------ IAM and policies

    def test_no_wildcard_action_or_resource_in_any_allow(self):
        documents = list(policy_documents(self.resources))
        self.assertGreaterEqual(len(documents), 12)
        for where, document in documents:
            for statement in document["Statement"]:
                if statement["Effect"] != "Allow" or (where, statement.get("Sid")) in AUTH_TOKEN_STATEMENTS:
                    continue
                for action in as_list(statement["Action"]):
                    self.assertNotIn("*", action, f"{where}: {action}")
                    self.assertNotIn(":Get*", action, where)
                for resource in as_list(statement.get("Resource", [])):
                    self.assertNotEqual(resource, "*", where)
                    if isinstance(resource, str):
                        self.assertFalse(resource.endswith(":*:*"), where)

    def test_only_the_ecr_layer_bucket_is_open_to_any_principal(self):
        open_to_all = [(where, s) for where, d in policy_documents(self.resources) for s in d["Statement"]
                       if s.get("Principal") == "*" and s["Effect"] == "Allow"]
        self.assertEqual([(w, s["Sid"]) for w, s in open_to_all], [("S3Endpoint.PolicyDocument", "EcrImageLayers")])
        statement = open_to_all[0][1]
        self.assertEqual(statement["Action"], "s3:GetObject")
        self.assertEqual(statement["Resource"], LAYER_BUCKET)

    def test_get_authorization_token_is_the_one_named_exception(self):
        # CLAUDE.md rule 3 and docs/design/frame-analysis.md §6: ecr:GetAuthorizationToken has no
        # resource-level permissions, so it is allowed on '*', alone in its statement, only on
        # ExecutionRole and in the ecr.api endpoint policy (principal ExecutionRole).
        found = {}
        for where, document in policy_documents(self.resources):
            for statement in document["Statement"]:
                actions = as_list(statement["Action"])
                if "ecr:GetAuthorizationToken" in actions or (where, statement.get("Sid")) in AUTH_TOKEN_STATEMENTS:
                    found[(where, statement.get("Sid"))] = statement
        self.assertEqual(set(found), AUTH_TOKEN_STATEMENTS)
        for key, statement in found.items():
            self.assertEqual(statement["Effect"], "Allow", key)
            self.assertEqual(statement["Action"], "ecr:GetAuthorizationToken", key)
            self.assertEqual(statement["Resource"], "*", key)
            self.assertNotIn("Condition", statement, key)
        endpoint = found[("EcrApiEndpoint.PolicyDocument", "EcrAuthToken")]
        self.assertEqual(endpoint["Principal"], {"AWS": {"Fn::GetAtt": ["ExecutionRole", "Arn"]}})
        self.assertNotIn("Principal", found[("ExecutionRole.analysis-execution", "EcrAuthToken")])
        text = TEMPLATE.read_text()
        self.assertEqual(text.count("Approved exception (CLAUDE.md rule 3; docs/design/frame-analysis.md section 6)"), 2,
                         "each statement carries its 'why' comment")

    def test_roles_are_assumed_only_by_their_service_in_this_account(self):
        services = {"ExecutionRole": "ecs-tasks.amazonaws.com", "TaskRole": "ecs-tasks.amazonaws.com",
                    "StateMachineRole": "states.amazonaws.com"}
        self.assertEqual(set(self.of_type("AWS::IAM::Role")), set(services))
        for role, service in services.items():
            (trust,) = self.resources[role]["Properties"]["AssumeRolePolicyDocument"]["Statement"]
            self.assertEqual(trust["Principal"], {"Service": service}, role)
            self.assertEqual(trust["Condition"]["StringEquals"]["aws:SourceAccount"], {"Ref": "AWS::AccountId"}, role)
        self.assertEqual(self.of_type("AWS::IAM::Policy"), {}, "every permission is on its role")
        self.assertEqual(self.of_type("AWS::IAM::ManagedPolicy"), {})
        for role in services:
            self.assertNotIn("ManagedPolicyArns", self.resources[role]["Properties"], role)

    def test_execution_role_pulls_this_repository_and_writes_this_log_group_only(self):
        sts = role_statements(self.resources, "ExecutionRole")
        self.assertEqual(set(sts), {"EcrAuthToken", "PullAnalysisImage", "TaskLogs"})
        self.assertEqual(sts["PullAnalysisImage"]["Resource"], {"Fn::GetAtt": ["Repository", "Arn"]})
        self.assertEqual(sorted(sts["PullAnalysisImage"]["Action"]),
                         ["ecr:BatchCheckLayerAvailability", "ecr:BatchGetImage", "ecr:GetDownloadUrlForLayer"])
        self.assertEqual(sts["TaskLogs"]["Action"], ["logs:CreateLogStream", "logs:PutLogEvents"])
        self.assertEqual(sts["TaskLogs"]["Resource"], {"Fn::Sub": "${LogGroup.Arn}:*"})

    def test_task_role_has_the_designs_permissions_only(self):
        sts = role_statements(self.resources, "TaskRole")
        self.assertEqual(set(sts), {"ObservationObjects", "ObservationsKeyViaS3", "AnalysisRows", "ComparisonStars",
                                    "TableEncryptionViaDynamoDB"})
        objects = sts["ObservationObjects"]
        self.assertEqual(objects["Resource"], RESPONSES_PREFIX)
        self.assertEqual(sorted(objects["Action"]), ["s3:AbortMultipartUpload", "s3:DeleteObject", "s3:GetObject",
                                                     "s3:ListMultipartUploadParts", "s3:PutObject"])
        key = sts["ObservationsKeyViaS3"]
        self.assertEqual(key["Resource"], OBSERVATIONS_KEY)
        self.assertEqual(key["Action"], ["kms:Decrypt", "kms:GenerateDataKey"])
        self.assertEqual(key["Condition"]["StringEquals"]["kms:ViaService"], {"Fn::Sub": "s3.${AWS::Region}.amazonaws.com"})
        contexts = key["Condition"]["StringLike"]["kms:EncryptionContext:aws:s3:arn"]
        self.assertEqual(contexts[1], RESPONSES_PREFIX)
        rows = sts["AnalysisRows"]
        self.assertEqual(rows["Resource"], TABLE_ARN, "the table, not its indexes")
        self.assertEqual(rows["Action"], ["dynamodb:UpdateItem", "dynamodb:PutItem", "dynamodb:Query"])
        self.assertEqual(rows["Condition"], {"ForAllValues:StringLike": {"dynamodb:LeadingKeys": ["REQ#*"]}})
        # Photometry (T-104): the request's comparison stars, Query only, RequestsTable itself, REQ# partitions.
        comps = sts["ComparisonStars"]
        self.assertEqual((comps["Action"], comps["Resource"]),
                         ("dynamodb:Query", {"Fn::ImportValue": "observatorygrid-requests-table-arn"}))
        self.assertEqual(comps["Condition"], {"ForAllValues:StringLike": {"dynamodb:LeadingKeys": ["REQ#*"]}})
        table_key = sts["TableEncryptionViaDynamoDB"]
        self.assertEqual(table_key["Resource"], DATA_KEY)
        self.assertEqual(table_key["Condition"]["StringEquals"]["kms:ViaService"],
                         {"Fn::Sub": "dynamodb.${AWS::Region}.amazonaws.com"})

    def test_state_machine_role_runs_only_this_clusters_two_task_families(self):
        sts = role_statements(self.resources, "StateMachineRole")
        self.assertEqual(set(sts), {"RunAnalysisTasks", "WatchAnalysisTasks", "PassTaskRoles", "SyncTaskEvents",
                                    "NotifyAnalysisReady", "MarkAnalysisFailed", "TableEncryptionViaDynamoDB"})
        notify = sts["NotifyAnalysisReady"]
        self.assertEqual((notify["Action"], notify["Resource"]),
                         ("lambda:InvokeFunction", {"Fn::ImportValue": "observatorygrid-analysis-ready-function-arn"}))
        run = sts["RunAnalysisTasks"]
        self.assertEqual(run["Action"], "ecs:RunTask")
        families = [r["Fn::Sub"].rsplit("/", 1)[1] for r in run["Resource"]]
        self.assertEqual(families, ["observatorygrid-analysis-analyze:*", "observatorygrid-analysis-photometry:*",
                                    "observatorygrid-analysis-archive:*"])
        self.assertEqual(run["Condition"], {"ArnEquals": {"ecs:cluster": {"Fn::GetAtt": ["Cluster", "Arn"]}}})
        self.assertTrue(sts["WatchAnalysisTasks"]["Resource"]["Fn::Sub"].endswith(":task/observatorygrid-analysis/*"))
        passed = sts["PassTaskRoles"]
        self.assertEqual(passed["Resource"], [{"Fn::GetAtt": ["ExecutionRole", "Arn"]}, {"Fn::GetAtt": ["TaskRole", "Arn"]}])
        self.assertEqual(passed["Condition"], {"StringEquals": {"iam:PassedToService": "ecs-tasks.amazonaws.com"}})
        self.assertTrue(sts["SyncTaskEvents"]["Resource"]["Fn::Sub"].endswith(":rule/StepFunctionsGetEventsForECSTaskRule"))
        mark = sts["MarkAnalysisFailed"]
        self.assertEqual((mark["Action"], mark["Resource"]), ("dynamodb:UpdateItem", TABLE_ARN))
        self.assertEqual(mark["Condition"], {"ForAllValues:StringLike": {"dynamodb:LeadingKeys": ["REQ#*"]}})
        self.assertEqual(self.resources["Cluster"]["Properties"]["ClusterName"], "observatorygrid-analysis")

    # ------------------------------------------------------------ network

    def test_no_route_to_the_internet(self):
        found = {lid: r["Type"] for lid, r in self.resources.items() if r["Type"] in INTERNET_TYPES}
        self.assertEqual(found, {})
        subnets = self.of_type("AWS::EC2::Subnet")
        self.assertEqual(set(subnets), {"PrivateSubnetA", "PrivateSubnetB"})
        for lid, subnet in subnets.items():
            self.assertIs(subnet["Properties"]["MapPublicIpOnLaunch"], False, lid)
        self.assertEqual(len(self.of_type("AWS::EC2::RouteTable")), 1)
        associations = self.of_type("AWS::EC2::SubnetRouteTableAssociation").values()
        self.assertEqual({a["Properties"]["RouteTableId"]["Ref"] for a in associations}, {"PrivateRouteTable"})
        self.assertNotIn("ENABLED", TEMPLATE.read_text().replace("DISABLED", ""))

    def test_the_tasks_accept_no_inbound_and_send_only_https_to_the_endpoints(self):
        task_sg = self.resources["TaskSecurityGroup"]["Properties"]
        self.assertNotIn("SecurityGroupIngress", task_sg)
        for lid, rule in self.of_type("AWS::EC2::SecurityGroupIngress").items():
            self.assertNotEqual(rule["Properties"]["GroupId"], {"Ref": "TaskSecurityGroup"}, lid)
        egress = list(task_sg["SecurityGroupEgress"]) + [
            r["Properties"] for r in self.of_type("AWS::EC2::SecurityGroupEgress").values()
            if r["Properties"]["GroupId"] == {"Ref": "TaskSecurityGroup"}]
        targets = []
        for rule in egress:
            self.assertEqual((rule["IpProtocol"], rule["FromPort"], rule["ToPort"]), ("tcp", 443, 443))
            self.assertNotIn("CidrIp", rule)
            self.assertNotIn("CidrIpv6", rule)
            targets.append(rule.get("DestinationPrefixListId") or rule.get("DestinationSecurityGroupId"))
        self.assertEqual(targets, [{"Ref": "S3PrefixListId"}, {"Ref": "DynamoDbPrefixListId"},
                                   {"Ref": "EndpointSecurityGroup"}])

    def test_the_endpoints_accept_https_from_the_tasks_only_and_send_nothing(self):
        endpoint_sg = self.resources["EndpointSecurityGroup"]["Properties"]
        (ingress,) = endpoint_sg["SecurityGroupIngress"]
        self.assertEqual((ingress["IpProtocol"], ingress["FromPort"], ingress["ToPort"]), ("tcp", 443, 443))
        self.assertEqual(ingress["SourceSecurityGroupId"], {"Ref": "TaskSecurityGroup"})
        (egress,) = endpoint_sg["SecurityGroupEgress"]
        self.assertEqual(egress["CidrIp"], "127.0.0.1/32")
        for lid, rule in self.of_type("AWS::EC2::SecurityGroupEgress").items():
            self.assertNotEqual(rule["Properties"]["GroupId"], {"Ref": "EndpointSecurityGroup"}, lid)

    def test_endpoints_gateway_for_s3_and_dynamodb_interface_in_one_az_with_private_dns(self):
        endpoints = self.of_type("AWS::EC2::VPCEndpoint")
        services = {lid: e["Properties"]["ServiceName"]["Fn::Sub"].split("${AWS::Region}.", 1)[1]
                    for lid, e in endpoints.items()}
        self.assertEqual(services, {"S3Endpoint": "s3", "DynamoDbEndpoint": "dynamodb", "EcrApiEndpoint": "ecr.api",
                                    "EcrDkrEndpoint": "ecr.dkr", "LogsEndpoint": "logs"})
        for lid, endpoint in endpoints.items():
            props = endpoint["Properties"]
            self.assertIn("PolicyDocument", props, lid)
            if lid in ("S3Endpoint", "DynamoDbEndpoint"):
                self.assertEqual(props["VpcEndpointType"], "Gateway", lid)
                self.assertEqual(props["RouteTableIds"], [{"Ref": "PrivateRouteTable"}], lid)
            else:
                self.assertEqual(props["VpcEndpointType"], "Interface", lid)
                self.assertIs(props["PrivateDnsEnabled"], True, lid)
                self.assertEqual(props["SubnetIds"], [{"Ref": "PrivateSubnetA"}], lid)
                self.assertEqual(props["SecurityGroupIds"], [{"Ref": "EndpointSecurityGroup"}], lid)
        self.assertIs(self.resources["Vpc"]["Properties"]["EnableDnsSupport"], True)
        self.assertIs(self.resources["Vpc"]["Properties"]["EnableDnsHostnames"], True)

    def test_endpoint_policies_name_the_repository_bucket_and_table_only(self):
        def statements(lid):
            return {s["Sid"]: s for s in self.resources[lid]["Properties"]["PolicyDocument"]["Statement"]}

        s3 = statements("S3Endpoint")
        self.assertEqual(set(s3), {"Observations", "EcrImageLayers"})
        self.assertEqual(s3["Observations"]["Resource"], RESPONSES_PREFIX)
        self.assertEqual(s3["Observations"]["Principal"], {"AWS": {"Fn::GetAtt": ["TaskRole", "Arn"]}})
        dynamodb = statements("DynamoDbEndpoint")
        self.assertEqual(set(dynamodb), {"ResponsesTable", "ComparisonStars"})
        self.assertEqual(dynamodb["ResponsesTable"]["Resource"], TABLE_ARN)
        self.assertEqual(dynamodb["ComparisonStars"]["Resource"],
                         {"Fn::ImportValue": "observatorygrid-requests-table-arn"})
        self.assertEqual(dynamodb["ComparisonStars"]["Action"], "dynamodb:Query")
        for st in dynamodb.values():
            self.assertEqual(st["Principal"], {"AWS": {"Fn::GetAtt": ["TaskRole", "Arn"]}})
        self.assertEqual(set(statements("EcrApiEndpoint")), {"EcrAuthToken", "PullAnalysisImage"})
        self.assertEqual(set(statements("EcrDkrEndpoint")), {"PullAnalysisImage"})
        for lid in ("EcrApiEndpoint", "EcrDkrEndpoint"):
            ecr = statements(lid)["PullAnalysisImage"]
            self.assertEqual(ecr["Resource"], {"Fn::GetAtt": ["Repository", "Arn"]}, lid)
            self.assertEqual(ecr["Principal"], {"AWS": {"Fn::GetAtt": ["ExecutionRole", "Arn"]}}, lid)
        (logs,) = statements("LogsEndpoint").values()
        self.assertEqual(logs["Resource"], {"Fn::Sub": "${LogGroup.Arn}:*"})

    # ------------------------------------------------------------ ECR and ECS

    def test_repository_immutable_scanned_keeps_five(self):
        import json
        props = self.resources["Repository"]["Properties"]
        self.assertEqual(props["RepositoryName"], "observatorygrid-analysis")
        self.assertEqual(props["ImageTagMutability"], "IMMUTABLE")
        self.assertIs(props["ImageScanningConfiguration"]["ScanOnPush"], True)
        (rule,) = json.loads(props["LifecyclePolicy"]["LifecyclePolicyText"])["rules"]
        self.assertEqual(rule["selection"], {"tagStatus": "any", "countType": "imageCountMoreThan", "countNumber": 5})
        self.assertEqual(rule["action"], {"type": "expire"})

    def test_cluster_has_fargate_and_spot(self):
        props = self.resources["Cluster"]["Properties"]
        self.assertEqual(props["CapacityProviders"], ["FARGATE", "FARGATE_SPOT"])

    def test_task_definitions_follow_section_6(self):
        for lid, command in (("AnalyzeTaskDefinition", "analyze"), ("PhotometryTaskDefinition", "photometry"),
                             ("ArchiveTaskDefinition", "archive")):
            props = self.resources[lid]["Properties"]
            self.assertEqual((props["Cpu"], props["Memory"]), ("2048", "8192"), lid)
            self.assertEqual(props["EphemeralStorage"], {"SizeInGiB": 50}, lid)
            self.assertEqual(props["RuntimePlatform"]["CpuArchitecture"], "X86_64", lid)  # ASTAP amd64, T-079
            self.assertEqual(props["RequiresCompatibilities"], ["FARGATE"], lid)
            self.assertEqual(props["NetworkMode"], "awsvpc", lid)
            self.assertEqual(props["ExecutionRoleArn"], {"Fn::GetAtt": ["ExecutionRole", "Arn"]}, lid)
            self.assertEqual(props["TaskRoleArn"], {"Fn::GetAtt": ["TaskRole", "Arn"]}, lid)
            (container,) = props["ContainerDefinitions"]
            self.assertEqual(container["Command"], [command], lid)
            self.assertEqual(container["Image"], {"Fn::Sub": "${Repository.RepositoryUri}:${ImageTag}"}, lid)
            self.assertIs(container["Privileged"], False, lid)
            self.assertEqual(container["LogConfiguration"]["Options"]["awslogs-group"], {"Ref": "LogGroup"}, lid)
        env = {e["Name"]: e["Value"] for e in
               self.resources["PhotometryTaskDefinition"]["Properties"]["ContainerDefinitions"][0]["Environment"]}
        self.assertEqual(env["REQUESTS_TABLE"], {"Fn::ImportValue": "observatorygrid-requests-table-name"})
        self.assertEqual(self.resources["LogGroup"]["Properties"]["RetentionInDays"], {"Ref": "LogRetentionDays"})
        self.assertEqual(self.template["Parameters"]["LogRetentionDays"]["Default"], 30)

    # ------------------------------------------------------------ state machine

    def states(self):
        return self.resources["StateMachine"]["Properties"]["Definition"]["States"]

    def successors(self, state):
        nexts = [state.get("Next")] + [c["Next"] for c in state.get("Catch", [])]
        nexts += [c["Next"] for c in state.get("Choices", [])] + [state.get("Default")]
        return [n for n in nexts if n]

    def reachable(self, start):
        states, seen, todo = self.states(), set(), [start]
        while todo:
            name = todo.pop()
            if name not in seen:
                seen.add(name)
                todo += self.successors(states[name])
        return seen

    def test_spot_first_then_on_demand_with_six_hour_timeouts(self):
        states = self.states()
        for spot, on_demand in (("Analyze", "AnalyzeOnDemand"), ("Photometry", "PhotometryOnDemand"),
                                ("Archive", "ArchiveOnDemand")):
            for name, provider in ((spot, "FARGATE_SPOT"), (on_demand, "FARGATE")):
                state = states[name]
                self.assertEqual(state["Resource"], "arn:aws:states:::ecs:runTask.sync", name)
                self.assertEqual(state["Parameters"]["CapacityProviderStrategy"],
                                 [{"CapacityProvider": provider, "Weight": 1}], name)
                self.assertEqual(state["TimeoutSeconds"], 21600, name)
                network = state["Parameters"]["NetworkConfiguration"]["AwsvpcConfiguration"]
                self.assertEqual(network["AssignPublicIp"], "DISABLED", name)
            (retry,) = states[spot]["Retry"]
            self.assertEqual(retry["MaxAttempts"], 1, spot)  # once more on Spot, then once on demand
            self.assertIn("States.TaskFailed", retry["ErrorEquals"])
            self.assertEqual(states[spot]["Catch"][-1], {"ErrorEquals": ["States.ALL"],
                                                         "ResultPath": f"$.{spot.lower()}Error", "Next": on_demand})
            self.assertNotIn("Retry", states[on_demand])

    def test_analysis_failure_marks_the_response_and_still_archives(self):
        states = self.states()
        self.assertEqual(states["AnalyzeOnDemand"]["Catch"][0]["Next"], "AnalysisFailed")
        self.assertEqual(states["Analyze"]["Catch"][0]["Next"], "AnalysisFailed")  # timeout: no second try
        mark = states["MarkAnalysisFailed"]
        self.assertEqual(mark["Resource"], "arn:aws:states:::dynamodb:updateItem")
        params = mark["Parameters"]
        self.assertEqual(params["TableName"], "${ResponsesTable}")
        self.assertEqual(params["Key"]["pk"], {"S.$": "States.Format('REQ#{}', $.requestId)"})
        self.assertEqual(params["Key"]["sk"], {"S.$": "States.Format('RESP#{}', $.responseId)"})
        self.assertEqual(params["ExpressionAttributeValues"][":failed"], {"S": "analysis-failed"})
        self.assertEqual(params["ConditionExpression"], "#status IN (:submitted, :analyzing)")
        self.assertEqual(mark["Next"], "Archive")
        self.assertEqual({c["Next"] for c in mark["Catch"]}, {"Archive"})
        # Archive is reached on every analysis outcome, and an analysis failure fails the execution.
        for start in ("Analyze", "AnalyzeOnDemand", "AnalysisFailed"):
            self.assertIn("Archive", self.reachable(start), start)
        self.assertEqual(states["Analyze"]["Next"], "NotifyReady")
        self.assertEqual(states["AnalyzeOnDemand"]["Next"], "NotifyReady")
        outcome = states["Outcome"]
        self.assertEqual(outcome["Choices"], [{"Variable": "$.analysisFailed", "IsPresent": True,
                                               "Next": "AnalysisFailedEnd"}])
        self.assertEqual(states["AnalysisFailedEnd"]["Type"], "Fail")
        self.assertEqual(states["ArchiveFailed"]["Type"], "Fail")
        self.assertEqual(states["ArchiveOnDemand"]["Catch"][0]["Next"], "ArchiveFailed")

    def test_a_finished_analysis_notifies_the_researcher_and_always_goes_on_to_archive(self):
        notify = self.states()["NotifyReady"]
        self.assertEqual(notify["Resource"], "arn:aws:states:::lambda:invoke")
        self.assertEqual(notify["Parameters"], {"FunctionName": "${AnalysisReadyFunction}",
                                                "Payload": {"requestId.$": "$.requestId", "responseId.$": "$.responseId"}})
        self.assertEqual(self.resources["StateMachine"]["Properties"]["DefinitionSubstitutions"]["AnalysisReadyFunction"],
                         {"Fn::ImportValue": "observatorygrid-analysis-ready-function-arn"})
        self.assertIsNone(notify["ResultPath"])
        # T-104: then photometry when the request needs it, then the archive.
        self.assertEqual(notify["Next"], "NeedsPhotometry")
        self.assertEqual([(c["ErrorEquals"], c["Next"]) for c in notify["Catch"]],
                         [(["States.ALL"], "NeedsPhotometry")])
        self.assertIn("Archive", self.reachable("NotifyReady"))
        # Only a finished analysis reaches it: never the failure path.
        self.assertNotIn("NotifyReady", self.reachable("AnalysisFailed"))

    def test_photometry_only_when_asked_between_analysis_and_archive(self):
        states = self.states()
        choice = states["NeedsPhotometry"]
        self.assertEqual(choice["Type"], "Choice")
        self.assertEqual(choice["Choices"], [{"And": [{"Variable": "$.photometry", "IsPresent": True},
                                                      {"Variable": "$.photometry", "BooleanEquals": True}],
                                              "Next": "Photometry"}])
        self.assertEqual(choice["Default"], "Archive")
        self.assertEqual(states["Photometry"]["Parameters"]["TaskDefinition"], "${PhotometryTask}")
        self.assertEqual(states["Photometry"]["Catch"][0], {"ErrorEquals": ["States.Timeout"],
                                                            "ResultPath": "$.photometryError",
                                                            "Next": "MarkPhotometryFailed"})
        self.assertEqual(states["PhotometryOnDemand"]["Catch"][0]["Next"], "MarkPhotometryFailed")
        for name in ("Photometry", "PhotometryOnDemand"):
            self.assertEqual(states[name]["Next"], "Archive")
        mark = states["MarkPhotometryFailed"]
        params = mark["Parameters"]
        self.assertEqual(params["TableName"], "${ResponsesTable}")
        self.assertEqual(params["ConditionExpression"], "#photometryStatus = :running")
        self.assertNotIn("status", params["ExpressionAttributeNames"].values())  # the response's status untouched
        self.assertEqual((mark["Next"], {c["Next"] for c in mark["Catch"]}), ("Archive", {"Archive"}))
        # Never after a failed analysis; the archive is reached from every photometry outcome.
        self.assertNotIn("Photometry", self.reachable("AnalysisFailed"))
        for start in ("Photometry", "PhotometryOnDemand", "MarkPhotometryFailed"):
            self.assertIn("Archive", self.reachable(start), start)
        self.assertEqual(self.resources["StateMachine"]["Properties"]["DefinitionSubstitutions"]["PhotometryTask"],
                         {"Ref": "PhotometryTaskDefinition"})

    def test_tasks_get_the_response_ids_and_nothing_else_from_the_input(self):
        for name in ("Analyze", "AnalyzeOnDemand", "Photometry", "PhotometryOnDemand", "Archive", "ArchiveOnDemand"):
            (override,) = self.states()[name]["Parameters"]["Overrides"]["ContainerOverrides"]
            self.assertEqual(override["Environment"], [{"Name": "REQUEST_ID", "Value.$": "$.requestId"},
                                                      {"Name": "RESPONSE_ID", "Value.$": "$.responseId"}], name)
            self.assertNotIn("Command", override, name)

    def test_failed_executions_alarm_the_operator_topic(self):
        props = self.resources["StateMachine"]["Properties"]
        self.assertEqual(props["StateMachineName"], "observatorygrid-analysis")
        self.assertEqual(props["StateMachineType"], "STANDARD")
        alarm = self.resources["FailedExecutionsAlarm"]["Properties"]
        self.assertEqual(alarm["AlarmActions"], [{"Ref": "OperatorTopic"}])
        metrics = {m["MetricStat"]["Metric"]["MetricName"] for m in alarm["Metrics"] if "MetricStat" in m}
        self.assertEqual(metrics, {"ExecutionsFailed", "ExecutionsTimedOut", "ExecutionsAborted"})
        for m in alarm["Metrics"]:
            if "MetricStat" in m:
                self.assertEqual(m["MetricStat"]["Metric"]["Dimensions"],
                                 [{"Name": "StateMachineArn", "Value": {"Ref": "StateMachine"}}])
        (publish, _tls) = self.resources["OperatorTopicPolicy"]["Properties"]["PolicyDocument"]["Statement"]
        self.assertEqual(publish["Principal"], {"Service": "cloudwatch.amazonaws.com"})
        self.assertEqual(self.template["Outputs"]["StateMachineArn"]["Export"]["Name"],
                         "observatorygrid-analysis-state-machine-arn")


class ApiStartsTheAnalysis(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.template = load(API_TEMPLATE)
        cls.resources = cls.template["Resources"]

    def test_responses_function_may_start_this_state_machine_and_stop_its_executions_only(self):
        policy = self.resources["ResponsesStartAnalysis"]
        self.assertEqual(policy["Condition"], "HasAnalysisStateMachine")
        self.assertEqual(policy["Properties"]["Roles"], [{"Ref": "ResponsesRole"}])
        (start, stop) = policy["Properties"]["PolicyDocument"]["Statement"]
        self.assertEqual(start["Action"], "states:StartExecution")
        self.assertEqual(start["Resource"], {"Ref": "AnalysisStateMachineArn"})
        # Moderation stops a running execution first (frame-analysis.md section 8; T-082).
        self.assertEqual(stop["Action"], "states:StopExecution")
        self.assertEqual(stop["Resource"], {"Fn::Sub": "arn:${AWS::Partition}:states:${AWS::Region}:${AWS::AccountId}"
                                                       ":execution:observatorygrid-analysis:*"})
        pattern = self.template["Parameters"]["AnalysisStateMachineArn"]["AllowedPattern"]
        self.assertTrue(pattern.endswith(":stateMachine:observatorygrid-analysis$"))
        # Nobody else may touch Step Functions: the parameter's pattern, the two actions, the executions' ARN.
        text = API_TEMPLATE.read_text()
        self.assertEqual(text.count("states:"), 4)

    def test_the_analysis_ready_function_reads_the_response_and_emails_only(self):
        role = self.resources["AnalysisReadyRole"]["Properties"]
        sts = {s["Sid"]: s for p in role["Policies"] for s in p["PolicyDocument"]["Statement"]}
        self.assertEqual(set(sts), {"Logs", "Responses", "RequestsRead", "ProfileRead", "ResponsesEmail",
                                    "TableEncryptionViaDynamoDB"})
        # T-100: Query reads the response's ANALYSIS# rows for the request-fit report (same REQ# partition).
        self.assertEqual(sts["Responses"]["Action"], ["dynamodb:GetItem", "dynamodb:UpdateItem", "dynamodb:Query"])
        self.assertEqual(sts["Responses"]["Resource"], {"Fn::GetAtt": ["ResponsesTable", "Arn"]})
        for sid in ("Responses", "RequestsRead"):
            self.assertEqual(sts[sid]["Condition"], {"ForAllValues:StringLike": {"dynamodb:LeadingKeys": ["REQ#*"]}})
        self.assertEqual(sts["RequestsRead"]["Action"], "dynamodb:GetItem")
        self.assertEqual(sts["ProfileRead"]["Action"], "dynamodb:GetItem")
        self.assertEqual(sts["ResponsesEmail"]["Action"], "ses:SendEmail")
        fn = self.resources["AnalysisReadyFunction"]["Properties"]
        self.assertEqual(fn["Role"], {"Fn::GetAtt": ["AnalysisReadyRole", "Arn"]})
        self.assertEqual(fn["Code"], "../api/dist/analysis-ready")
        self.assertEqual(self.template["Outputs"]["AnalysisReadyFunctionArn"]["Export"]["Name"],
                         "observatorygrid-analysis-ready-function-arn")
        # No resource policy: only identities in the account with lambda:InvokeFunction on it (the state machine).
        permissions = [r for r in self.resources.values() if r["Type"] == "AWS::Lambda::Permission"
                       and r["Properties"]["FunctionName"] in ({"Ref": "AnalysisReadyFunction"},
                                                               {"Fn::GetAtt": ["AnalysisReadyFunction", "Arn"]})]
        self.assertEqual(permissions, [])

    def test_the_api_exports_what_the_analysis_stack_imports(self):
        exports = {o["Export"]["Name"] for o in self.template["Outputs"].values() if "Export" in o}
        imports = set()

        def walk(value):
            if isinstance(value, dict):
                if "Fn::ImportValue" in value:
                    imports.add(value["Fn::ImportValue"])
                for v in value.values():
                    walk(v)
            elif isinstance(value, list):
                for v in value:
                    walk(v)

        walk(load()["Resources"])
        self.assertEqual(imports, {"observatorygrid-observations-bucket", "observatorygrid-observations-key-arn",
                                   "observatorygrid-responses-table-arn", "observatorygrid-responses-table-name",
                                   "observatorygrid-requests-table-arn", "observatorygrid-requests-table-name",
                                   "observatorygrid-data-key-arn", "observatorygrid-analysis-ready-function-arn"})
        self.assertLessEqual(imports, exports)


if __name__ == "__main__":
    unittest.main()
