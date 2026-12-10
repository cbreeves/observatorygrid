# SPDX-License-Identifier: Apache-2.0
"""Tests of the auth function's account-erasure rights in infrastructure/api.yaml
(docs/design/authorization.md §5, §5.1; CLAUDE.md rule 3).

The auth function may delete a user's USER# records, rewrite who appears in
audit entries, and rewrite createdBy/grantedBy/updatedBy and reviewerSub on
existing items. It must never be able to create a grant: so no PutItem, no
UpdateItem outside AUDIT#, no Scan, no wildcards.
"""
import re
import unittest
from pathlib import Path

from cfnlint.decode import cfn_yaml

ROOT = Path(__file__).resolve().parents[2]
TEMPLATE = ROOT / "infrastructure" / "api.yaml"
ERASURE_TS = ROOT / "api" / "src" / "lib" / "erasure.ts"

AUTHZ = {"Fn::GetAtt": ["AuthzTable", "Arn"]}
APPLICATIONS = {"Fn::GetAtt": ["ApplicationsTable", "Arn"]}
INBOX = {"Fn::GetAtt": ["InboxTable", "Arn"]}
EQUIPMENT = {"Fn::GetAtt": ["EquipmentTable", "Arn"]}
REQUESTS = {"Fn::GetAtt": ["RequestsTable", "Arn"]}
RESPONSES = {"Fn::GetAtt": ["ResponsesTable", "Arn"]}
DATA_KEY = {"Fn::GetAtt": ["DataKey", "Arn"]}


def as_list(value):
    return list(value) if isinstance(value, list) else [value]


def plain(value):
    """cfn-lint's node classes as plain dicts, lists and strings."""
    if isinstance(value, dict):
        return {str(k): plain(v) for k, v in value.items()}
    if isinstance(value, list):
        return [plain(v) for v in value]
    return str(value) if isinstance(value, str) else value


def auth_statements(template=None):
    template = template or plain(cfn_yaml.load(str(TEMPLATE)))
    role = template["Resources"]["AuthRole"]["Properties"]
    return [s for policy in role["Policies"] for s in policy["PolicyDocument"]["Statement"]]


def on(statements, resource, action):
    """Statements that allow `action` on `resource`."""
    return [s for s in statements if resource in as_list(s["Resource"]) and action in as_list(s["Action"])]


def condition(statement, operator, key):
    return statement.get("Condition", {}).get(operator, {}).get(key)


class AuthRoleResponsesErasure(unittest.TestCase):
    """Account erasure and responses (docs/design/request-responses.md §8, T-072): delete responses and
    their items under REQ#* and the quota item under OBS#*, pseudonymize two attributes of a submitted
    response (PartiQL UPDATE), release other observers' quota counters, and delete or abort objects under
    responses/. No PutItem, no Scan, no object reads."""

    def test_dynamodb_rights_on_responses(self):
        statements = {s["Sid"]: s for s in auth_statements() if RESPONSES in as_list(s["Resource"])}
        self.assertEqual(sorted(statements), ["ErasureCommentsRewrite", "ErasureResponseQuotas", "ErasureResponses", "ErasureResponsesRewrite"])
        delete = statements["ErasureResponses"]
        self.assertEqual(sorted(as_list(delete["Action"])), ["dynamodb:DeleteItem", "dynamodb:Query"])
        self.assertEqual(condition(delete, "ForAllValues:StringLike", "dynamodb:LeadingKeys"), ["REQ#*", "OBS#*"])
        rewrite = statements["ErasureResponsesRewrite"]
        self.assertEqual(as_list(rewrite["Action"]), ["dynamodb:PartiQLUpdate"])
        self.assertEqual(condition(rewrite, "ForAllValues:StringLike", "dynamodb:LeadingKeys"), ["REQ#*"])
        self.assertEqual(condition(rewrite, "ForAllValues:StringEquals", "dynamodb:Attributes"), ["pk", "sk", "observerSub", "observerName"])
        self.assertEqual(condition(rewrite, "Null", "dynamodb:Attributes"), "false")
        comments = statements["ErasureCommentsRewrite"]
        self.assertEqual(as_list(comments["Action"]), ["dynamodb:PartiQLUpdate"])
        self.assertEqual(condition(comments, "ForAllValues:StringLike", "dynamodb:LeadingKeys"), ["REQ#*"])
        self.assertEqual(condition(comments, "ForAllValues:StringEquals", "dynamodb:Attributes"), ["pk", "sk", "authorSub"])
        self.assertEqual(condition(comments, "Null", "dynamodb:Attributes"), "false")
        quotas = statements["ErasureResponseQuotas"]
        self.assertEqual(as_list(quotas["Action"]), ["dynamodb:UpdateItem"])
        self.assertEqual(condition(quotas, "ForAllValues:StringLike", "dynamodb:LeadingKeys"), ["OBS#*"])
        self.assertEqual(condition(quotas, "ForAllValues:StringEquals", "dynamodb:Attributes"), ["pk", "sk", "usedBytes", "storedBytes", "reservedBytes"])
        self.assertEqual(condition(quotas, "Null", "dynamodb:Attributes"), "false")

    def test_s3_rights_delete_and_abort_under_responses_only(self):
        s3 = [s for s in auth_statements() if any(str(a).startswith("s3:") for a in as_list(s["Action"]))]
        self.assertEqual([s["Sid"] for s in s3], ["ErasureObservations"])
        self.assertEqual(sorted(as_list(s3[0]["Action"])), ["s3:AbortMultipartUpload", "s3:DeleteObject"])
        self.assertEqual([r["Fn::Sub"] for r in as_list(s3[0]["Resource"])],
                         ["arn:${AWS::Partition}:s3:::observatorygrid-observations-${AWS::AccountId}-${AWS::Region}/responses/*"])

    def test_the_eraser_uses_what_the_policy_allows(self):
        source = ERASURE_TS.read_text()
        self.assertIn("const RESPONSES_BY_OBSERVER = 'by-observer';", source)
        self.assertIn('SET "observerSub" = ? SET "observerName" = ?', source)
        self.assertIn('SET "authorSub" = ? WHERE "pk" = ?', source)


class AuthRoleErasureRights(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.statements = auth_statements()
        cls.by_sid = {s["Sid"]: s for s in cls.statements}

    def test_every_statement_allows_and_has_no_wildcards(self):
        for s in self.statements:
            self.assertEqual(s["Effect"], "Allow", s["Sid"])
            for action in as_list(s["Action"]):
                self.assertNotIn("*", action, s["Sid"])
            for resource in as_list(s["Resource"]):
                self.assertNotEqual(resource, "*", s["Sid"])

    def test_no_scan_put_or_batch_writes_on_any_table(self):
        forbidden = {"dynamodb:Scan", "dynamodb:PutItem", "dynamodb:BatchWriteItem", "dynamodb:PartiQLInsert", "dynamodb:PartiQLDelete"}
        for s in self.statements:
            for resource in (AUTHZ, APPLICATIONS, EQUIPMENT, INBOX, REQUESTS, RESPONSES):
                if resource in as_list(s["Resource"]):
                    self.assertFalse(forbidden & set(as_list(s["Action"])), s["Sid"])

    def test_every_access_to_the_authz_applications_equipment_inbox_and_requests_tables_is_limited_by_leading_keys(self):
        for s in self.statements:
            for resource in (AUTHZ, APPLICATIONS, EQUIPMENT, INBOX, REQUESTS, RESPONSES):
                if resource in as_list(s["Resource"]):
                    keys = condition(s, "ForAllValues:StringLike", "dynamodb:LeadingKeys")
                    self.assertTrue(keys, f"{s['Sid']} has no LeadingKeys condition")
                    self.assertNotIn("*", keys, s["Sid"])

    def test_update_item_on_authz_only_rewrites_audit_entries(self):
        # UpdateItem creates missing items, so it must never reach a grant.
        statements = on(self.statements, AUTHZ, "dynamodb:UpdateItem")
        self.assertEqual([s["Sid"] for s in statements], ["ErasureAuditRewrite"])
        s = statements[0]
        self.assertEqual(condition(s, "ForAllValues:StringLike", "dynamodb:LeadingKeys"), ["AUDIT#*"])
        self.assertEqual(condition(s, "ForAllValues:StringEquals", "dynamodb:Attributes"),
                         ["pk", "sk", "actorSub", "targetSub", "target", "before", "after"])
        self.assertEqual(on(self.statements, APPLICATIONS, "dynamodb:UpdateItem"), [])
        self.assertEqual(on(self.statements, INBOX, "dynamodb:UpdateItem"), [])

    def test_delete_only_user_records(self):
        for resource in (AUTHZ, APPLICATIONS, EQUIPMENT):
            for s in on(self.statements, resource, "dynamodb:DeleteItem"):
                self.assertEqual(condition(s, "ForAllValues:StringLike", "dynamodb:LeadingKeys"), ["USER#*"], s["Sid"])

    def test_metadata_rewrite_is_partiql_update_of_the_by_attributes_only(self):
        statements = on(self.statements, AUTHZ, "dynamodb:PartiQLUpdate")
        self.assertEqual([s["Sid"] for s in statements], ["ErasureMetadataRewrite"])
        s = statements[0]
        self.assertEqual(as_list(s["Action"]), ["dynamodb:PartiQLUpdate"])
        self.assertEqual(sorted(condition(s, "ForAllValues:StringLike", "dynamodb:LeadingKeys")),
                         sorted(["PERM#*", "ROLE#*", "USER#*", "ROUTE#*", "FLAG#*"]))
        self.assertEqual(condition(s, "ForAllValues:StringEquals", "dynamodb:Attributes"),
                         ["pk", "sk", "createdBy", "grantedBy", "updatedBy"])

    def test_reviewer_rewrite_is_partiql_update_of_reviewer_sub_only(self):
        statements = on(self.statements, APPLICATIONS, "dynamodb:PartiQLUpdate")
        self.assertEqual([s["Sid"] for s in statements], ["ErasureReviewerRewrite"])
        s = statements[0]
        self.assertEqual(as_list(s["Action"]), ["dynamodb:PartiQLUpdate"])
        self.assertEqual(condition(s, "ForAllValues:StringLike", "dynamodb:LeadingKeys"), ["USER#*"])
        self.assertEqual(condition(s, "ForAllValues:StringEquals", "dynamodb:Attributes"), ["pk", "sk", "reviewerSub"])

    def test_metadata_reads_cover_the_partitions_but_not_config(self):
        s = self.by_sid["ErasureMetadataRead"]
        self.assertEqual(as_list(s["Action"]), ["dynamodb:Query"])
        self.assertEqual(sorted(condition(s, "ForAllValues:StringLike", "dynamodb:LeadingKeys")),
                         sorted(["PERM#*", "ROLE#*", "ROUTE#*", "FLAG#*"]))

    def test_index_queries_are_exactly_the_erasure_indexes(self):
        indexes = set()
        for s in self.statements:
            for resource in as_list(s["Resource"]):
                if isinstance(resource, dict) and "Fn::Sub" in resource and "/index/" in resource["Fn::Sub"]:
                    self.assertEqual(as_list(s["Action"]), ["dynamodb:Query"], s["Sid"])
                    indexes.add(resource["Fn::Sub"])
        self.assertEqual(indexes, {
            "${AuthTable.Arn}/index/by-sub",
            "${AuthzTable.Arn}/index/audit-by-actor",
            "${AuthzTable.Arn}/index/audit-by-target",
            "${ApplicationsTable.Arn}/index/by-id",
            "${RequestsTable.Arn}/index/by-owner",
            "${RequestsTable.Arn}/index/by-observer",
            "${InboxTable.Arn}/index/by-sender",
            "${ResponsesTable.Arn}/index/by-observer",
        })

    def test_inbox_erasure_deletes_and_rewrites_only_messages(self):
        # Deletes only MSG# items (messages and their replies), never a rate counter or salt...
        deletes = on(self.statements, INBOX, "dynamodb:DeleteItem")
        self.assertEqual([s["Sid"] for s in deletes], ["ErasureInboxMessages"])
        self.assertEqual(condition(deletes[0], "ForAllValues:StringLike", "dynamodb:LeadingKeys"), ["MSG#*"])
        # ...and rewrites only authorSub on existing items (PartiQL UPDATE never creates one).
        rewrites = on(self.statements, INBOX, "dynamodb:PartiQLUpdate")
        self.assertEqual([s["Sid"] for s in rewrites], ["ErasureInboxReplyRewrite"])
        self.assertEqual(as_list(rewrites[0]["Action"]), ["dynamodb:PartiQLUpdate"])
        self.assertEqual(condition(rewrites[0], "ForAllValues:StringLike", "dynamodb:LeadingKeys"), ["MSG#*"])
        self.assertEqual(condition(rewrites[0], "ForAllValues:StringEquals", "dynamodb:Attributes"), ["pk", "sk", "authorSub"])
        source = ERASURE_TS.read_text()
        self.assertIn("'authorSub'", source)
        self.assertIn("INBOX_BY_SENDER = 'by-sender'", source)

    def test_the_eraser_rewrites_exactly_the_attributes_the_policy_allows(self):
        source = ERASURE_TS.read_text()
        attrs = re.search(r"const METADATA_ATTRIBUTES = \[([^\]]*)\]", source)
        self.assertIsNotNone(attrs)
        in_code = re.findall(r"'(\w+)'", attrs.group(1))
        policy = condition(self.by_sid["ErasureMetadataRewrite"], "ForAllValues:StringEquals", "dynamodb:Attributes")
        self.assertEqual(["pk", "sk", *in_code], policy)
        prefixes = re.search(r"const METADATA_PARTITIONS = \[([^\]]*)\]", source)
        self.assertIsNotNone(prefixes)
        in_code = sorted(p + "*" for p in re.findall(r"'([A-Z]+#)'", prefixes.group(1)))
        self.assertEqual(in_code, sorted(condition(self.by_sid["ErasureMetadataRewrite"], "ForAllValues:StringLike", "dynamodb:LeadingKeys")))
        self.assertIn("'reviewerSub'", source)


class Helpers(unittest.TestCase):
    def test_on_finds_statements_by_resource_and_action(self):
        statements = [
            {"Sid": "A", "Effect": "Allow", "Action": ["dynamodb:Query", "dynamodb:DeleteItem"], "Resource": AUTHZ},
            {"Sid": "B", "Effect": "Allow", "Action": "dynamodb:UpdateItem", "Resource": [APPLICATIONS]},
        ]
        self.assertEqual([s["Sid"] for s in on(statements, AUTHZ, "dynamodb:DeleteItem")], ["A"])
        self.assertEqual([s["Sid"] for s in on(statements, APPLICATIONS, "dynamodb:UpdateItem")], ["B"])
        self.assertEqual(on(statements, AUTHZ, "dynamodb:UpdateItem"), [])


if __name__ == "__main__":
    unittest.main()


class ResearcherRoleAuthzRights(unittest.TestCase):
    """The researcher function reads role exclusions for approval (T-055,
    docs/design/equipment.md §2) and can never write a grant or an exclusion."""

    @classmethod
    def setUpClass(cls):
        template = plain(cfn_yaml.load(str(TEMPLATE)))
        role = template["Resources"]["ResearcherRole"]["Properties"]
        cls.statements = [s for policy in role["Policies"] for s in policy["PolicyDocument"]["Statement"]]

    def test_authz_reads_are_get_item_on_role_items_only(self):
        reads = [s for s in self.statements if AUTHZ in as_list(s["Resource"])
                 and set(as_list(s["Action"])) & {"dynamodb:GetItem", "dynamodb:Query", "dynamodb:Scan"}]
        self.assertEqual([s["Sid"] for s in reads], ["AuthzRoleExclusions"])
        self.assertEqual(as_list(reads[0]["Action"]), ["dynamodb:GetItem"])
        self.assertEqual(condition(reads[0], "ForAllValues:StringLike", "dynamodb:LeadingKeys"), ["ROLE#*"])

    def test_no_authz_write_reaches_role_partitions(self):
        writes = {"dynamodb:PutItem", "dynamodb:UpdateItem", "dynamodb:DeleteItem", "dynamodb:PartiQLUpdate",
                  "dynamodb:PartiQLInsert", "dynamodb:BatchWriteItem"}
        for s in self.statements:
            if AUTHZ in as_list(s["Resource"]) and set(as_list(s["Action"])) & writes:
                keys = (condition(s, "ForAllValues:StringLike", "dynamodb:LeadingKeys")
                        or condition(s, "ForAllValues:StringEquals", "dynamodb:LeadingKeys"))
                self.assertTrue(keys, s["Sid"])
                self.assertFalse(any(k.startswith("ROLE#") or k == "*" for k in keys), s["Sid"])


class InboxRoleRights(unittest.TestCase):
    """The inbox function (docs/design/contact-inbox.md §5): its own table, flags and audit entries
    in AuthzTable, SES from the domain identity. It can never write authorization data, read
    anything else in AuthzTable, or delete a message."""

    @classmethod
    def setUpClass(cls):
        template = plain(cfn_yaml.load(str(TEMPLATE)))
        role = template["Resources"]["InboxRole"]["Properties"]
        cls.statements = [s for policy in role["Policies"] for s in policy["PolicyDocument"]["Statement"]]
        cls.by_sid = {s["Sid"]: s for s in cls.statements}

    def test_every_statement_allows_and_has_no_wildcards(self):
        for s in self.statements:
            self.assertEqual(s["Effect"], "Allow", s["Sid"])
            for action in as_list(s["Action"]):
                self.assertNotIn("*", action, s["Sid"])
            for resource in as_list(s["Resource"]):
                self.assertNotEqual(resource, "*", s["Sid"])

    def test_authz_access_is_flag_reads_and_audit_puts_only(self):
        authz = [s for s in self.statements if AUTHZ in as_list(s["Resource"])]
        self.assertEqual(sorted(s["Sid"] for s in authz), ["AuthzAuditEntries", "ReadFeatureFlags"])
        flags = self.by_sid["ReadFeatureFlags"]
        self.assertEqual(as_list(flags["Action"]), ["dynamodb:GetItem"])
        self.assertEqual(condition(flags, "ForAllValues:StringLike", "dynamodb:LeadingKeys"), ["CONFIG", "FLAG#*"])
        audit = self.by_sid["AuthzAuditEntries"]
        self.assertEqual(as_list(audit["Action"]), ["dynamodb:PutItem"])
        self.assertEqual(condition(audit, "ForAllValues:StringLike", "dynamodb:LeadingKeys"), ["AUDIT#*"])
        self.assertEqual(condition(audit, "Null", "dynamodb:Attributes"), "false")
        # No index of AuthzTable, and no other table but its own and the usage counters.
        for s in self.statements:
            for resource in as_list(s["Resource"]):
                if isinstance(resource, dict) and "Fn::Sub" in resource and "/index/" in str(resource["Fn::Sub"]):
                    self.assertEqual(resource["Fn::Sub"], "${InboxTable.Arn}/index/by-status", s["Sid"])
                if isinstance(resource, dict) and "Fn::GetAtt" in resource:
                    self.assertIn(resource["Fn::GetAtt"][0], ["InboxTable", "AuthzTable", "UsageTable", "DataKey"], s["Sid"])

    def test_no_delete_scan_or_batch_on_the_inbox_table(self):
        forbidden = {"dynamodb:DeleteItem", "dynamodb:Scan", "dynamodb:BatchWriteItem", "dynamodb:PartiQLDelete"}
        for s in self.statements:
            self.assertFalse(forbidden & set(as_list(s["Action"])), s["Sid"])

    def test_email_only_from_the_domain_identity(self):
        ses = [s for s in self.statements if any(str(a).startswith("ses:") for a in as_list(s["Action"]))]
        self.assertEqual([s["Sid"] for s in ses], ["InboxEmail"])
        self.assertEqual(as_list(ses[0]["Action"]), ["ses:SendEmail"])
        self.assertIn({"Fn::ImportValue": "observatorygrid-email-identity-arn"}, as_list(ses[0]["Resource"]))


class AuthRoleEquipmentErasure(unittest.TestCase):
    """Account erasure deletes the user's EquipmentTable partition (docs/design/equipment.md §6)
    and nothing more: Query and DeleteItem on USER#*, no KMS rights for site locations."""

    def test_query_and_delete_on_user_partitions_only(self):
        statements = [s for s in auth_statements() if EQUIPMENT in as_list(s["Resource"])]
        self.assertEqual([s["Sid"] for s in statements], ["ErasureEquipment"])
        self.assertEqual(sorted(as_list(statements[0]["Action"])), ["dynamodb:DeleteItem", "dynamodb:Query"])
        self.assertEqual(condition(statements[0], "ForAllValues:StringLike", "dynamodb:LeadingKeys"), ["USER#*"])

    def test_auth_cannot_open_site_locations(self):
        for s in auth_statements():
            if DATA_KEY in as_list(s["Resource"]) and "kms:Decrypt" in as_list(s["Action"]):
                self.assertNotEqual(condition(s, "StringEquals", "kms:EncryptionContext:purpose"), "site-location", s["Sid"])


class AuthRoleRequestsErasure(unittest.TestCase):
    """Account erasure deletes a researcher's requests with the commitments to them, and an
    observer's commitments (docs/design/science-requests.md §8): found through by-owner and
    by-observer, then Query and DeleteItem on REQ#* only. Nothing else on RequestsTable."""

    def test_query_and_delete_on_request_partitions_only(self):
        statements = [s for s in auth_statements() if REQUESTS in as_list(s["Resource"])]
        self.assertEqual([s["Sid"] for s in statements], ["ErasureRequests"])
        self.assertEqual(sorted(as_list(statements[0]["Action"])), ["dynamodb:DeleteItem", "dynamodb:Query"])
        self.assertEqual(condition(statements[0], "ForAllValues:StringLike", "dynamodb:LeadingKeys"), ["REQ#*"])

    def test_the_eraser_uses_the_indexes_the_policy_allows(self):
        source = ERASURE_TS.read_text()
        self.assertIn("const REQUESTS_BY_OWNER = 'by-owner';", source)
        self.assertIn("const REQUESTS_BY_OBSERVER = 'by-observer';", source)
        statement = {s["Sid"]: s for s in auth_statements()}["ErasureRequestIndexes"]
        self.assertEqual(as_list(statement["Action"]), ["dynamodb:Query"])
        self.assertEqual([r["Fn::Sub"] for r in as_list(statement["Resource"])],
                         ["${RequestsTable.Arn}/index/by-owner", "${RequestsTable.Arn}/index/by-observer"])


class RequestsRoleRights(unittest.TestCase):
    """The requests function (docs/design/science-requests.md §9): its own table's REQ# items and
    indexes; EquipmentTable, ProfileTable and ApplicationsTable read-only (T-064); audit entries and
    the version bump on AuthzTable; the data key only to decrypt site locations (or through DynamoDB)."""

    @classmethod
    def setUpClass(cls):
        template = plain(cfn_yaml.load(str(TEMPLATE)))
        cls.template = template
        role = template["Resources"]["RequestsRole"]["Properties"]
        cls.statements = [s for policy in role["Policies"] for s in policy["PolicyDocument"]["Statement"]]
        cls.by_sid = {s["Sid"]: s for s in cls.statements}

    def test_every_statement_allows_and_has_no_wildcards(self):
        for s in self.statements:
            self.assertEqual(s["Effect"], "Allow", s["Sid"])
            for action in as_list(s["Action"]):
                self.assertNotIn("*", action, s["Sid"])
            for resource in as_list(s["Resource"]):
                self.assertNotEqual(resource, "*", s["Sid"])

    def test_requests_table_only_in_request_partitions_without_scan(self):
        statements = [s for s in self.statements if REQUESTS in as_list(s["Resource"])]
        self.assertEqual([s["Sid"] for s in statements], ["Requests"])
        s = statements[0]
        self.assertEqual(condition(s, "ForAllValues:StringLike", "dynamodb:LeadingKeys"), ["REQ#*"])
        self.assertEqual(sorted(as_list(s["Action"])),
                         ["dynamodb:DeleteItem", "dynamodb:GetItem", "dynamodb:PutItem", "dynamodb:Query", "dynamodb:UpdateItem"])

    def test_indexes_are_its_own_and_query_only(self):
        indexes = [(s["Sid"], r["Fn::Sub"]) for s in self.statements for r in as_list(s["Resource"])
                   if isinstance(r, dict) and "Fn::Sub" in r and "/index/" in r["Fn::Sub"]]
        self.assertEqual(indexes, [("RequestIndexes", f"${{RequestsTable.Arn}}/index/{i}")
                                   for i in ("by-status", "by-owner", "by-observer")])
        self.assertEqual(as_list(self.by_sid["RequestIndexes"]["Action"]), ["dynamodb:Query"])
        # The indexes exist on the table.
        table = self.template["Resources"]["RequestsTable"]["Properties"]
        self.assertEqual([g["IndexName"] for g in table["GlobalSecondaryIndexes"]], ["by-status", "by-owner", "by-observer"])

    def test_equipment_is_read_only_in_user_partitions(self):
        statements = [s for s in self.statements if EQUIPMENT in as_list(s["Resource"])]
        self.assertEqual([s["Sid"] for s in statements], ["EquipmentRead"])
        self.assertEqual(as_list(statements[0]["Action"]), ["dynamodb:Query"])
        self.assertEqual(condition(statements[0], "ForAllValues:StringLike", "dynamodb:LeadingKeys"), ["USER#*"])

    def test_authz_only_audit_entries_and_the_version(self):
        statements = [s for s in self.statements if AUTHZ in as_list(s["Resource"])]
        self.assertEqual([s["Sid"] for s in statements], ["AuthzAuditEntries", "AuthzVersion"])
        audit, version = statements
        self.assertEqual(as_list(audit["Action"]), ["dynamodb:PutItem"])
        self.assertEqual(condition(audit, "ForAllValues:StringLike", "dynamodb:LeadingKeys"), ["AUDIT#*"])
        self.assertEqual(condition(audit, "ForAllValues:StringEquals", "dynamodb:Attributes"),
                         ["pk", "sk", "at", "actorSub", "action", "target", "targetSub", "before", "after"])
        self.assertEqual(as_list(version["Action"]), ["dynamodb:UpdateItem"])
        self.assertEqual(condition(version, "ForAllValues:StringEquals", "dynamodb:LeadingKeys"), ["CONFIG"])
        self.assertEqual(condition(version, "ForAllValues:StringEquals", "dynamodb:Attributes"), ["pk", "sk", "version"])
        for s in statements:
            self.assertEqual(condition(s, "Null", "dynamodb:Attributes"), "false", s["Sid"])

    def test_profiles_and_applications_are_read_only(self):
        # Display names (GetItem by sub) and the request owner's applications (Query in USER#).
        profile = [s for s in self.statements if {"Fn::GetAtt": ["ProfileTable", "Arn"]} in as_list(s["Resource"])]
        self.assertEqual([s["Sid"] for s in profile], ["ProfileRead"])
        self.assertEqual(as_list(profile[0]["Action"]), ["dynamodb:GetItem"])
        apps = [s for s in self.statements if {"Fn::GetAtt": ["ApplicationsTable", "Arn"]} in as_list(s["Resource"])]
        self.assertEqual([s["Sid"] for s in apps], ["ApplicationsRead"])
        self.assertEqual(as_list(apps[0]["Action"]), ["dynamodb:Query"])
        self.assertEqual(condition(apps[0], "ForAllValues:StringLike", "dynamodb:LeadingKeys"), ["USER#*"])
        # No index of either table.
        for s in self.statements:
            for r in as_list(s["Resource"]):
                if isinstance(r, dict) and "Fn::Sub" in r:
                    self.assertNotRegex(r["Fn::Sub"], r"(ProfileTable|ApplicationsTable)\.Arn", s["Sid"])

    def test_responses_only_for_retention(self):
        # The close hook (T-074, request-responses.md §8): Query of keys and retainUntil, UpdateItem of the two
        # retention attributes, both in REQ# partitions, with the Null guard.
        on = [s for s in self.statements if RESPONSES in as_list(s["Resource"])]
        self.assertEqual([s["Sid"] for s in on], ["ResponsesRetentionRead", "ResponsesRetentionWrite"])
        read, write = on
        self.assertEqual(as_list(read["Action"]), ["dynamodb:Query"])
        self.assertEqual(condition(read, "ForAllValues:StringEquals", "dynamodb:Attributes"), ["pk", "sk", "retainUntil"])
        self.assertEqual(condition(read, "StringEquals", "dynamodb:Select"), "SPECIFIC_ATTRIBUTES")
        self.assertEqual(as_list(write["Action"]), ["dynamodb:UpdateItem"])
        self.assertEqual(condition(write, "ForAllValues:StringEquals", "dynamodb:Attributes"), ["pk", "sk", "retainUntil", "retainBucket"])
        for s in on:
            self.assertEqual(condition(s, "ForAllValues:StringLike", "dynamodb:LeadingKeys"), ["REQ#*"], s["Sid"])
            self.assertEqual(condition(s, "Null", "dynamodb:Attributes"), "false", s["Sid"])

    def test_no_other_table(self):
        # ResponsesTable only as checked in test_responses_only_for_retention.
        allowed = ("RequestsTable", "EquipmentTable", "ProfileTable", "ApplicationsTable", "AuthzTable", "UsageTable", "ResponsesTable")
        for s in self.statements:
            for resource in as_list(s["Resource"]):
                if isinstance(resource, dict) and "Fn::GetAtt" in resource and resource["Fn::GetAtt"][0].endswith("Table"):
                    self.assertIn(resource["Fn::GetAtt"][0], allowed, s["Sid"])

    def test_data_key_only_to_decrypt_site_locations_or_through_dynamodb(self):
        on_key = [s for s in self.statements if DATA_KEY in as_list(s["Resource"])]
        self.assertEqual(sorted(s["Sid"] for s in on_key), ["SiteLocationsDecrypt", "TableEncryptionViaDynamoDB"])
        via = self.by_sid["TableEncryptionViaDynamoDB"]
        self.assertEqual(condition(via, "StringEquals", "kms:ViaService"),
                         {"Fn::Sub": "dynamodb.${AWS::Region}.amazonaws.com"})
        sites = self.by_sid["SiteLocationsDecrypt"]
        self.assertEqual(as_list(sites["Action"]), ["kms:Decrypt"])
        self.assertEqual(condition(sites, "StringEquals", "kms:EncryptionContext:purpose"), "site-location")
        self.assertEqual(condition(sites, "ForAllValues:StringEquals", "kms:EncryptionContextKeys"), ["purpose", "sub"])
        self.assertEqual(condition(sites, "Null", "kms:EncryptionContextKeys"), "false")

    def test_the_schedule_and_its_invoke_permission(self):
        resources = self.template["Resources"]
        rule = resources["RequestsExpirySchedule"]
        self.assertEqual(rule["Type"], "AWS::Events::Rule")
        self.assertEqual([t["Arn"] for t in rule["Properties"]["Targets"]], [{"Fn::GetAtt": ["RequestsFunction", "Arn"]}])
        from_events = {k: v for k, v in resources.items()
                       if v["Type"] == "AWS::Lambda::Permission" and v["Properties"]["Principal"] == "events.amazonaws.com"}
        # One permission per schedule: the requests expiry, the costs fetch (CostsFetchRights) and the
        # responses retention sweep (T-071).
        self.assertEqual(sorted(from_events), ["CostsFetchScheduleInvokePermission", "RequestsScheduleInvokePermission", "ResponsesSweepInvokePermission"])
        props = from_events["RequestsScheduleInvokePermission"]["Properties"]
        self.assertEqual(props["FunctionName"], {"Ref": "RequestsFunction"})
        self.assertEqual(props["SourceArn"], {"Fn::GetAtt": ["RequestsExpirySchedule", "Arn"]})
        sweep = from_events["ResponsesSweepInvokePermission"]["Properties"]
        self.assertEqual(sweep["FunctionName"], {"Ref": "ResponsesSweepFunction"})
        self.assertEqual(sweep["SourceArn"], {"Fn::GetAtt": ["ResponsesSweepSchedule", "Arn"]})
        self.assertEqual([t["Arn"] for t in resources["ResponsesSweepSchedule"]["Properties"]["Targets"]],
                         [{"Fn::GetAtt": ["ResponsesSweepFunction", "Arn"]}])

    def test_usage_read_may_read_its_metrics(self):
        names = self.template["Resources"]["UsageReadFunction"]["Properties"]["Environment"]["Variables"]["FUNCTION_NAMES"]
        self.assertIn('"requests":"${RequestsFunction}"', names["Fn::Sub"])


class CostsRights(unittest.TestCase):
    """Platform costs (docs/design/platform-costs.md §4; CLAUDE.md rule 3): the approved exception
    (ce:GetCostAndUsage and ce:GetCostForecast on "*") is on CostsFetchRole only, read-only, with its
    comment; everything else of that role is scoped; GET /api/costs runs without any Cost Explorer right."""

    @classmethod
    def setUpClass(cls):
        cls.template = plain(cfn_yaml.load(str(TEMPLATE)))
        cls.text = TEMPLATE.read_text()

    def statements(self, role):
        props = self.template["Resources"][role]["Properties"]
        return [s for policy in props["Policies"] for s in policy["PolicyDocument"]["Statement"]]

    def test_only_the_fetch_role_has_cost_explorer_actions(self):
        for lid, res in self.template["Resources"].items():
            if res["Type"] != "AWS::IAM::Role":
                continue
            for s in self.statements(lid) if "Policies" in res["Properties"] else []:
                ce = [a for a in as_list(s["Action"]) if a.lower().startswith("ce:")]
                if lid == "CostsFetchRole" and s["Sid"] == "CostExplorerRead":
                    self.assertEqual(ce, ["ce:GetCostAndUsage", "ce:GetCostForecast"])
                else:
                    self.assertEqual(ce, [], f"{lid}/{s['Sid']}")

    def test_the_exception_is_the_only_wildcard_of_the_fetch_role(self):
        for s in self.statements("CostsFetchRole"):
            self.assertEqual(s["Effect"], "Allow", s["Sid"])
            for action in as_list(s["Action"]):
                self.assertNotIn("*", action, s["Sid"])
            wildcard = "*" in as_list(s["Resource"])
            self.assertEqual(wildcard, s["Sid"] == "CostExplorerRead", s["Sid"])
        self.assertEqual(as_list(next(s for s in self.statements("CostsFetchRole") if s["Sid"] == "CostExplorerRead")["Resource"]), ["*"])

    def test_the_fetch_role_is_otherwise_scoped(self):
        by_sid = {s["Sid"]: s for s in self.statements("CostsFetchRole")}
        self.assertEqual(sorted(by_sid), ["CostExplorerRead", "CountUsers", "CountVisits", "Logs", "WriteSnapshots"])
        self.assertEqual(sorted(as_list(by_sid["WriteSnapshots"]["Action"])), ["dynamodb:GetItem", "dynamodb:PutItem"])
        self.assertEqual(by_sid["WriteSnapshots"]["Resource"], {"Fn::GetAtt": ["CostsTable", "Arn"]})
        self.assertEqual(as_list(by_sid["CountVisits"]["Action"]), ["dynamodb:Query"])
        self.assertEqual(by_sid["CountVisits"]["Resource"], {"Fn::GetAtt": ["UsageTable", "Arn"]})
        self.assertEqual(as_list(by_sid["CountUsers"]["Action"]), ["cognito-idp:DescribeUserPool"])
        self.assertEqual(by_sid["CountUsers"]["Resource"], {"Fn::ImportValue": "observatorygrid-user-pool-arn"})

    def test_the_exception_carries_its_comment(self):
        block = self.text.split("- Sid: CostExplorerRead", 1)[1].split("Resource: '*'", 1)[0]
        self.assertIn("CLAUDE.md rule 3", block)
        self.assertIn("docs/design/platform-costs.md section 4", block)

    def test_the_read_function_only_reads_the_snapshot(self):
        by_sid = {s["Sid"]: s for s in self.statements("CostsRole")}
        self.assertEqual(sorted(by_sid), ["Logs", "ReadSnapshot", "UsageCounters"])
        self.assertEqual(as_list(by_sid["ReadSnapshot"]["Action"]), ["dynamodb:GetItem"])
        self.assertEqual(by_sid["ReadSnapshot"]["Resource"], {"Fn::GetAtt": ["CostsTable", "Arn"]})
        for s in by_sid.values():
            self.assertNotEqual(s["Resource"], "*", s["Sid"])
        resources = self.template["Resources"]
        self.assertEqual(resources["CostsFunction"]["Properties"]["Role"], {"Fn::GetAtt": ["CostsRole", "Arn"]})
        self.assertEqual(resources["CostsFetchFunction"]["Properties"]["Role"], {"Fn::GetAtt": ["CostsFetchRole", "Arn"]})
        self.assertEqual(resources["CostsIntegration"]["Properties"]["IntegrationUri"], {"Fn::GetAtt": ["CostsFunction", "Arn"]})

    def test_the_daily_schedule_invokes_only_the_fetch(self):
        resources = self.template["Resources"]
        rule = resources["CostsFetchSchedule"]
        self.assertEqual(rule["Type"], "AWS::Events::Rule")
        self.assertEqual(rule["Properties"]["ScheduleExpression"], "cron(0 7 * * ? *)")
        self.assertEqual([t["Arn"] for t in rule["Properties"]["Targets"]], [{"Fn::GetAtt": ["CostsFetchFunction", "Arn"]}])
        props = resources["CostsFetchScheduleInvokePermission"]["Properties"]
        self.assertEqual(props["FunctionName"], {"Ref": "CostsFetchFunction"})
        self.assertEqual(props["SourceArn"], {"Fn::GetAtt": ["CostsFetchSchedule", "Arn"]})
        # The fetch is not reachable through the HTTP API.
        for res in resources.values():
            if res["Type"] == "AWS::Lambda::Permission" and res["Properties"]["Principal"] == "apigateway.amazonaws.com":
                self.assertNotEqual(res["Properties"]["FunctionName"], {"Ref": "CostsFetchFunction"})

    def test_the_table_has_ttl_and_pitr(self):
        p = self.template["Resources"]["CostsTable"]["Properties"]
        self.assertEqual(p["TimeToLiveSpecification"], {"AttributeName": "expiresAt", "Enabled": True})
        self.assertTrue(p["PointInTimeRecoverySpecification"]["PointInTimeRecoveryEnabled"])


class EquipmentRoleRights(unittest.TestCase):
    """The equipment function (docs/design/equipment.md §6, §7): its own table's USER# partitions,
    and the data key only for site locations (or through DynamoDB)."""

    @classmethod
    def setUpClass(cls):
        template = plain(cfn_yaml.load(str(TEMPLATE)))
        role = template["Resources"]["EquipmentRole"]["Properties"]
        cls.statements = [s for policy in role["Policies"] for s in policy["PolicyDocument"]["Statement"]]
        cls.by_sid = {s["Sid"]: s for s in cls.statements}

    def test_every_statement_allows_and_has_no_wildcards(self):
        for s in self.statements:
            self.assertEqual(s["Effect"], "Allow", s["Sid"])
            for action in as_list(s["Action"]):
                self.assertNotIn("*", action, s["Sid"])
            for resource in as_list(s["Resource"]):
                self.assertNotEqual(resource, "*", s["Sid"])

    def test_table_access_is_limited_to_user_partitions_without_scan(self):
        statements = [s for s in self.statements if EQUIPMENT in as_list(s["Resource"])]
        self.assertEqual([s["Sid"] for s in statements], ["Equipment"])
        s = statements[0]
        self.assertEqual(condition(s, "ForAllValues:StringLike", "dynamodb:LeadingKeys"), ["USER#*"])
        self.assertEqual(sorted(as_list(s["Action"])),
                         ["dynamodb:DeleteItem", "dynamodb:PutItem", "dynamodb:Query", "dynamodb:UpdateItem"])

    def test_no_other_table_but_the_usage_counter(self):
        for s in self.statements:
            for resource in as_list(s["Resource"]):
                if isinstance(resource, dict) and "Fn::GetAtt" in resource and resource["Fn::GetAtt"][0].endswith("Table"):
                    self.assertIn(resource["Fn::GetAtt"][0], ("EquipmentTable", "UsageTable"), s["Sid"])
                if isinstance(resource, dict) and "Fn::Sub" in resource:
                    self.assertNotIn("/index/", resource["Fn::Sub"], s["Sid"])

    def test_data_key_only_for_site_locations_or_through_dynamodb(self):
        on_key = [s for s in self.statements if DATA_KEY in as_list(s["Resource"])]
        self.assertEqual(sorted(s["Sid"] for s in on_key), ["SiteLocations", "TableEncryptionViaDynamoDB"])
        via = self.by_sid["TableEncryptionViaDynamoDB"]
        self.assertEqual(condition(via, "StringEquals", "kms:ViaService"),
                         {"Fn::Sub": "dynamodb.${AWS::Region}.amazonaws.com"})
        sites = self.by_sid["SiteLocations"]
        self.assertEqual(sorted(as_list(sites["Action"])), ["kms:Decrypt", "kms:Encrypt"])
        self.assertEqual(condition(sites, "StringEquals", "kms:EncryptionContext:purpose"), "site-location")
        self.assertEqual(condition(sites, "ForAllValues:StringEquals", "kms:EncryptionContextKeys"), ["purpose", "sub"])
        self.assertEqual(condition(sites, "Null", "kms:EncryptionContextKeys"), "false")

    def test_the_code_uses_the_context_the_policy_allows(self):
        source = (ROOT / "api" / "src" / "lib" / "kms.ts").read_text()
        context = re.search(r"siteLocationContext = \(sub: string\) => \(\{ purpose: '([\w-]+)', sub \}\)", source)
        self.assertIsNotNone(context)
        self.assertEqual(context.group(1), condition(self.by_sid["SiteLocations"], "StringEquals", "kms:EncryptionContext:purpose"))
