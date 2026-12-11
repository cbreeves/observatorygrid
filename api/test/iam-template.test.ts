// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const template = readFileSync(new URL('../../infrastructure/api.yaml', import.meta.url), 'utf8');

/** Splits the template into IAM statements by their `- Sid:` lines. */
function statements(text: string): { sid: string; body: string }[] {
  const parts = text.split(/^\s*- Sid: /m).slice(1);
  return parts.map((p) => ({ sid: p.split('\n')[0].trim(), body: p }));
}

test('every ForAllValues on dynamodb:Attributes also requires the key to be present', () => {
  const guarded = statements(template).filter((s) => /^\s*dynamodb:Attributes:/m.test(s.body));
  assert.ok(guarded.length >= 5, 'expected the attribute-limited statements to be found');
  for (const s of guarded) {
    assert.match(s.body, /^\s*'?Null'?:\s*\n\s*dynamodb:Attributes: 'false'/m, `${s.sid} lacks Null on dynamodb:Attributes`);
  }
  assert.ok(guarded.some((g) => g.sid === 'ReadMfaStatusOnly'));
});

/** The statements of one role's inline policies (from the role's `Type:` line to the next resource). */
function roleStatements(role: string): { sid: string; body: string }[] {
  const start = template.indexOf(`\n  ${role}:\n    Type: AWS::IAM::Role`);
  assert.ok(start >= 0, `${role} not found`);
  const rest = template.slice(start + 1);
  const end = rest.slice(1).search(/^ {2}[A-Za-z0-9]+:\s*$/m);
  return statements(end < 0 ? rest : rest.slice(0, end + 1));
}

test('every ForAllValues on kms:EncryptionContextKeys also requires the key to be present', () => {
  const guarded = statements(template).filter((s) => /^\s*kms:EncryptionContextKeys:/m.test(s.body));
  assert.ok(guarded.some((g) => g.sid === 'SiteLocations'));
  for (const s of guarded) {
    assert.match(s.body, /^\s*'?Null'?:\s*\n\s*kms:EncryptionContextKeys: 'false'/m, `${s.sid} lacks Null on kms:EncryptionContextKeys`);
  }
});

test('the equipment function uses the data key directly only for site locations, with purpose and sub as the only context keys', () => {
  const sts = roleStatements('EquipmentRole');
  const onKey = sts.filter((s) => /Resource: !GetAtt DataKey\.Arn/.test(s.body));
  assert.deepEqual(onKey.map((s) => s.sid).sort(), ['SiteLocations', 'TableEncryptionViaDynamoDB']);
  const sites = onKey.find((s) => s.sid === 'SiteLocations')!;
  assert.match(sites.body, /Action: \[kms:Encrypt, kms:Decrypt\]/);
  assert.match(sites.body, /StringEquals:\s*\n\s*kms:EncryptionContext:purpose: site-location\b/);
  assert.match(sites.body, /ForAllValues:StringEquals:\s*\n\s*kms:EncryptionContextKeys: \[purpose, sub\]/);
  assert.match(onKey.find((s) => s.sid === 'TableEncryptionViaDynamoDB')!.body, /kms:ViaService: !Sub dynamodb\./);
  // No other function may use the site-location purpose, except the requests function's decrypt-only statement
  // (search, T-064; tested below). Each role's statements are named exactly.
  const elsewhere = statements(template).filter((s) => /kms:EncryptionContext:purpose: site-location/.test(s.body));
  assert.deepEqual(elsewhere.map((s) => s.sid), ['SiteLocations', 'SiteLocationsDecrypt']);
  assert.deepEqual(roleStatements('RequestsRole').filter((s) => /kms:EncryptionContext:purpose: site-location/.test(s.body)).map((s) => s.sid), ['SiteLocationsDecrypt']);
});

test('the equipment function reaches EquipmentTable only in USER# partitions, and no other table but the usage counter', () => {
  const sts = roleStatements('EquipmentRole');
  const onTable = sts.filter((s) => /EquipmentTable/.test(s.body));
  assert.deepEqual(onTable.map((s) => s.sid), ['Equipment']);
  assert.match(onTable[0].body, /ForAllValues:StringLike:\s*\n\s*dynamodb:LeadingKeys: \['USER#\*'\]/);
  assert.doesNotMatch(onTable[0].body, /dynamodb:Scan|dynamodb:BatchWriteItem|PartiQL/);
  for (const s of sts) {
    for (const [, table] of s.body.matchAll(/!GetAtt (\w+Table)\.Arn/g)) assert.ok(['EquipmentTable', 'UsageTable'].includes(table), `${s.sid}: ${table}`);
  }
  // Account erasure (AuthRole) deletes the partition: Query and DeleteItem on USER# only.
  const erasure = roleStatements('AuthRole').find((s) => s.sid === 'ErasureEquipment')!;
  assert.match(erasure.body, /Action: \[dynamodb:Query, dynamodb:DeleteItem\]/);
  assert.match(erasure.body, /dynamodb:LeadingKeys: \['USER#\*'\]/);
});

test('the requests function decrypts site locations only, only under { purpose: site-location, sub }', () => {
  const sts = roleStatements('RequestsRole');
  const onKey = sts.filter((s) => /Resource: !GetAtt DataKey\.Arn/.test(s.body));
  assert.deepEqual(onKey.map((s) => s.sid).sort(), ['SiteLocationsDecrypt', 'TableEncryptionViaDynamoDB']);
  const decrypt = onKey.find((s) => s.sid === 'SiteLocationsDecrypt')!;
  assert.match(decrypt.body, /Action: kms:Decrypt\s*\n/);
  assert.doesNotMatch(decrypt.body, /kms:Encrypt(?!ionContext)|GenerateDataKey/);
  assert.match(decrypt.body, /StringEquals:\s*\n\s*kms:EncryptionContext:purpose: site-location\b/);
  assert.match(decrypt.body, /ForAllValues:StringEquals:\s*\n\s*kms:EncryptionContextKeys: \[purpose, sub\]/);
  assert.match(decrypt.body, /^\s*'?Null'?:\s*\n\s*kms:EncryptionContextKeys: 'false'/m);
  assert.match(onKey.find((s) => s.sid === 'TableEncryptionViaDynamoDB')!.body, /kms:ViaService: !Sub dynamodb\./);
});

test('the requests function reaches RequestsTable only in REQ# partitions, EquipmentTable and ApplicationsTable read-only in USER# partitions, ProfileTable by GetItem only, and AuthzTable only for audit entries', () => {
  const sts = roleStatements('RequestsRole');
  const requests = sts.filter((s) => /!GetAtt RequestsTable\.Arn/.test(s.body));
  assert.deepEqual(requests.map((s) => s.sid), ['Requests']);
  assert.match(requests[0].body, /ForAllValues:StringLike:\s*\n\s*dynamodb:LeadingKeys: \['REQ#\*'\]/);
  assert.doesNotMatch(requests[0].body, /dynamodb:Scan|dynamodb:BatchWriteItem|PartiQL/);
  // Indexes: exactly its own three, Query only.
  const indexes = sts.filter((s) => /\/index\//.test(s.body));
  assert.deepEqual(indexes.map((s) => s.sid), ['RequestIndexes']);
  assert.match(indexes[0].body, /Action: dynamodb:Query\s*\n/);
  assert.deepEqual([...indexes[0].body.matchAll(/RequestsTable\.Arn\}\/index\/([\w-]+)/g)].map((m) => m[1]), ['by-status', 'by-owner', 'by-observer']);
  const equipment = sts.filter((s) => /EquipmentTable/.test(s.body));
  assert.deepEqual(equipment.map((s) => s.sid), ['EquipmentRead']);
  assert.match(equipment[0].body, /Action: dynamodb:Query\s*\n/);
  assert.match(equipment[0].body, /dynamodb:LeadingKeys: \['USER#\*'\]/);
  // Display names and researcher details (T-064): read-only.
  const profiles = sts.filter((s) => /ProfileTable/.test(s.body));
  assert.deepEqual(profiles.map((s) => s.sid), ['ProfileRead']);
  assert.match(profiles[0].body, /Action: dynamodb:GetItem\s*\n/);
  const applications = sts.filter((s) => /ApplicationsTable/.test(s.body));
  assert.deepEqual(applications.map((s) => s.sid), ['ApplicationsRead']);
  assert.match(applications[0].body, /Action: dynamodb:Query\s*\n/);
  assert.match(applications[0].body, /dynamodb:LeadingKeys: \['USER#\*'\]/);
  const authz = sts.filter((s) => /AuthzTable/.test(s.body));
  assert.deepEqual(authz.map((s) => s.sid), ['AuthzAuditEntries', 'AuthzVersion']);
  assert.match(authz[0].body, /Action: dynamodb:PutItem\s*\n/);
  assert.match(authz[0].body, /dynamodb:LeadingKeys: \['AUDIT#\*'\]/);
  assert.match(authz[1].body, /Action: dynamodb:UpdateItem\s*\n/);
  assert.match(authz[1].body, /dynamodb:LeadingKeys: \[CONFIG\]/);
  for (const s of authz) assert.match(s.body, /^\s*'?Null'?:\s*\n\s*dynamodb:Attributes: 'false'/m, `${s.sid} lacks the Null guard`);
  // The close hook (T-074, request-responses.md §8): responses' retention only. Query reads the keys and retainUntil
  // (SPECIFIC_ATTRIBUTES), UpdateItem writes retainUntil and retainBucket, both in REQ# partitions.
  const responses = sts.filter((s) => /ResponsesTable/.test(s.body));
  assert.deepEqual(responses.map((s) => s.sid), ['ResponsesRetentionRead', 'ResponsesRetentionWrite']);
  assert.match(responses[0].body, /Action: dynamodb:Query\s*\n\s*Resource: !GetAtt ResponsesTable\.Arn\n/);
  assert.match(responses[0].body, /dynamodb:Attributes: \[pk, sk, retainUntil\]/);
  assert.match(responses[0].body, /dynamodb:Select: SPECIFIC_ATTRIBUTES/);
  assert.match(responses[1].body, /Action: dynamodb:UpdateItem\s*\n\s*Resource: !GetAtt ResponsesTable\.Arn\n/);
  assert.match(responses[1].body, /dynamodb:Attributes: \[pk, sk, retainUntil, retainBucket\]/);
  for (const s of responses) {
    assert.match(s.body, /dynamodb:LeadingKeys: \['REQ#\*'\]/, s.sid);
    assert.match(s.body, /^\s*'?Null'?:\s*\n\s*dynamodb:Attributes: 'false'/m, `${s.sid} lacks the Null guard`);
  }
  for (const s of sts) {
    for (const [, table] of s.body.matchAll(/!GetAtt (\w+Table)\.Arn/g)) {
      assert.ok(['RequestsTable', 'EquipmentTable', 'ProfileTable', 'ApplicationsTable', 'AuthzTable', 'UsageTable', 'ResponsesTable'].includes(table), `${s.sid}: ${table}`);
    }
    assert.doesNotMatch(s.body, /Resource: '\*'/, s.sid);
  }
  // Account erasure (AuthRole): the two indexes, then Query and DeleteItem on REQ# only.
  const auth = roleStatements('AuthRole');
  const erasure = auth.find((s) => s.sid === 'ErasureRequests')!;
  assert.match(erasure.body, /Action: \[dynamodb:Query, dynamodb:DeleteItem\]/);
  assert.match(erasure.body, /dynamodb:LeadingKeys: \['REQ#\*'\]/);
  const idx = auth.find((s) => s.sid === 'ErasureRequestIndexes')!;
  assert.match(idx.body, /Action: dynamodb:Query\s*\n/);
  assert.deepEqual([...idx.body.matchAll(/RequestsTable\.Arn\}\/index\/([\w-]+)/g)].map((m) => m[1]), ['by-owner', 'by-observer']);
});

test('the expiry schedule invokes only the requests function, and only it may (events.amazonaws.com, that rule)', () => {
  const rule = /\n {2}RequestsExpirySchedule:\n([\s\S]*?)\n {2}\w+:\n/.exec(template)?.[1] ?? '';
  assert.match(rule, /Type: AWS::Events::Rule/);
  assert.match(rule, /ScheduleExpression: cron\(/);
  assert.match(rule, /Arn: !GetAtt RequestsFunction\.Arn/);
  // Exactly one EventBridge permission per schedule, each limited to its own rule and function.
  const fromEvents = lambdaPermissions().filter(([, , body]) => /Principal: events\.amazonaws\.com/.test(body));
  assert.deepEqual(fromEvents.map(([, name]) => name).sort(), ['CostsFetchScheduleInvokePermission', 'RequestsScheduleInvokePermission', 'ResponsesSweepInvokePermission']);
  const byName = (n: string) => fromEvents.find(([, name]) => name === n)![2];
  assert.match(byName('RequestsScheduleInvokePermission'), /FunctionName: !Ref RequestsFunction/);
  assert.match(byName('RequestsScheduleInvokePermission'), /SourceArn: !GetAtt RequestsExpirySchedule\.Arn/);
  assert.match(byName('ResponsesSweepInvokePermission'), /FunctionName: !Ref ResponsesSweepFunction/);
  assert.match(byName('ResponsesSweepInvokePermission'), /SourceArn: !GetAtt ResponsesSweepSchedule\.Arn/);
  // The costs fetch permission is checked in the platform costs tests below.
  for (const [, , body] of fromEvents) assert.match(body, /SourceAccount: !Ref AWS::AccountId/);
});

// ------------------------------------------------------------ platform costs (docs/design/platform-costs.md §4)

/** Every role in the template, by name. */
function roleNames(): string[] {
  return [...template.matchAll(/^ {2}(\w+):\n {4}Type: AWS::IAM::Role$/gm)].map((m) => m[1]);
}

test('only CostsFetchRole has Cost Explorer actions, exactly the approved two, in one statement', () => {
  const roles = roleNames();
  assert.ok(roles.includes('CostsFetchRole') && roles.includes('UsageReadRole') && roles.length >= 10, roles.join(','));
  for (const role of roles) {
    for (const s of roleStatements(role)) {
      const ce = /\bce:/.test(s.body);
      if (role === 'CostsFetchRole' && s.sid === 'CostExplorerRead') {
        assert.match(s.body, /Action: \[ce:GetCostAndUsage, ce:GetCostForecast\]\s*\n\s*Resource: '\*'/);
      } else {
        assert.equal(ce, false, `${role}/${s.sid} mentions ce:`);
      }
    }
  }
  // Nowhere else in the template, either (key policies, other resources).
  assert.equal([...template.matchAll(/\bce:Get/g)].length, 2);
});

test('the Cost Explorer statement is the only wildcard of CostsFetchRole, and carries its comment', () => {
  const sts = roleStatements('CostsFetchRole');
  assert.deepEqual(sts.map((s) => s.sid).sort(), ['CostExplorerRead', 'CountUsers', 'CountVisits', 'Logs', 'WriteSnapshots']);
  for (const s of sts) {
    assert.equal(/Resource: '\*'/.test(s.body), s.sid === 'CostExplorerRead', s.sid);
    assert.doesNotMatch(s.body, /Action:[^\n]*\*/, s.sid);
  }
  const ce = sts.find((s) => s.sid === 'CostExplorerRead')!;
  assert.match(ce.body, /CLAUDE\.md rule 3/);
  assert.match(ce.body, /docs\/design\/platform-costs\.md section 4/);
  assert.match(sts.find((s) => s.sid === 'WriteSnapshots')!.body, /Action: \[dynamodb:PutItem, dynamodb:GetItem\]\s*\n\s*Resource: !GetAtt CostsTable\.Arn/);
  assert.match(sts.find((s) => s.sid === 'CountVisits')!.body, /Action: dynamodb:Query\s*\n\s*Resource: !GetAtt UsageTable\.Arn/);
  assert.match(sts.find((s) => s.sid === 'CountUsers')!.body, /Action: cognito-idp:DescribeUserPool\s*\n\s*Resource: !ImportValue observatorygrid-user-pool-arn/);
});

test('GET /api/costs is served by CostsFunction, whose role only reads CostsTable (and counts API calls)', () => {
  const sts = roleStatements('CostsRole');
  assert.deepEqual(sts.map((s) => s.sid), ['Logs', 'ReadSnapshot', 'UsageCounters']);
  assert.match(sts[1].body, /Action: dynamodb:GetItem\s*\n\s*Resource: !GetAtt CostsTable\.Arn/);
  assert.match(sts[2].body, /Action: dynamodb:UpdateItem\s*\n\s*Resource: !GetAtt UsageTable\.Arn/);
  for (const s of sts) assert.doesNotMatch(s.body, /Resource: '\*'/, s.sid);
  assert.match(template, /\n {2}CostsFunction:\n[\s\S]*?Role: !GetAtt CostsRole\.Arn/);
  assert.match(template, /\n {2}CostsIntegration:\n[\s\S]*?IntegrationUri: !GetAtt CostsFunction\.Arn/);
  assert.match(template, /RouteKey: GET \/api\/costs\n\s*AuthorizationType: CUSTOM\n\s*AuthorizerId: !Ref JweAuthorizer\n\s*Target: !Sub integrations\/\$\{CostsIntegration\}/);
});

test('the costs schedule runs daily at 07:00 UTC and only it may invoke the fetch', () => {
  const rule = /\n {2}CostsFetchSchedule:\n([\s\S]*?)\n {2}\w+:\n/.exec(template)?.[1] ?? '';
  assert.match(rule, /Type: AWS::Events::Rule/);
  assert.match(rule, /ScheduleExpression: cron\(0 7 \* \* \? \*\)/);
  assert.match(rule, /Arn: !GetAtt CostsFetchFunction\.Arn/);
  const permissions = [...template.matchAll(/\n {2}(\w+):\n {4}Type: AWS::Lambda::Permission\n([\s\S]*?)(?=\n {2}\w+:\n|\nOutputs:)/g)];
  const onFetch = permissions.filter(([, , body]) => /FunctionName: !Ref CostsFetchFunction\b/.test(body));
  assert.deepEqual(onFetch.map(([, name]) => name), ['CostsFetchScheduleInvokePermission']);
  assert.match(onFetch[0][2], /Principal: events\.amazonaws\.com/);
  assert.match(onFetch[0][2], /SourceArn: !GetAtt CostsFetchSchedule\.Arn/);
});

// ---------------------------------------------------------------- observations storage (T-071)

/** Every `AWS::Lambda::Permission` resource: [match, name, body]. */
function lambdaPermissions(): RegExpMatchArray[] {
  return [...template.matchAll(/\n {2}(\w+):\n {4}Type: AWS::Lambda::Permission\n([\s\S]*?)(?=\n {2}\w+:\n|\nOutputs:)/g)];
}

/** One top-level resource's text, from its name to the next resource (comments before that included). */
function resource(name: string): string {
  const start = template.indexOf(`\n  ${name}:\n    Type: `);
  assert.ok(start >= 0, `${name} not found`);
  const rest = template.slice(start + 1);
  const end = rest.slice(1).search(/^ {2}[A-Za-z0-9]+:\s*$|^Outputs:/m);
  return end < 0 ? rest : rest.slice(0, end + 1);
}

const BUCKET_NAME = 'observatorygrid-observations-${AWS::AccountId}-${AWS::Region}';
const BUCKET_ARN = `arn:\${AWS::Partition}:s3:::${BUCKET_NAME}`;
const RESPONSE_ROLES = ['ResponsesRole', 'ObservationInspectRole', 'ResponsesSweepRole'];
const KEY_ACCESS = ['ResponsesKeyAccess', 'ObservationInspectKeyAccess'];

/** The statements of the three response roles and their separate key-access policies. */
function responseStatements(): { owner: string; sid: string; body: string }[] {
  return [
    ...RESPONSE_ROLES.flatMap((r) => roleStatements(r).map((s) => ({ owner: r, ...s }))),
    ...KEY_ACCESS.flatMap((p) => statements(resource(p)).map((s) => ({ owner: p, ...s }))),
  ];
}

test('the response functions have no wildcard action or resource', () => {
  const sts = responseStatements();
  assert.ok(sts.length >= 20, 'expected the response roles\' statements to be found');
  for (const { owner, sid, body } of sts) {
    assert.doesNotMatch(body, /Resource: '\*'|Resource:\s*\n\s*- '\*'/, `${owner}/${sid}: Resource '*'`);
    assert.doesNotMatch(body, /\b(s3|kms|dynamodb|ses|logs|iam|lambda):\*/, `${owner}/${sid}: wildcard action`);
    assert.doesNotMatch(body, /Action: '\*'/, `${owner}/${sid}`);
    // A resource may end in /* only as the responses/ prefix or a log stream.
    for (const [line] of body.matchAll(/^.*\/\*\s*$/gm)) {
      assert.match(line, /\/responses\/\*\s*$|LogGroup\.Arn\}:\*\s*$/, `${owner}/${sid}: ${line.trim()}`);
    }
  }
  // The key-access policies attach only to their own role.
  assert.match(resource('ResponsesKeyAccess'), /Roles: \[!Ref ResponsesRole\]/);
  assert.match(resource('ObservationInspectKeyAccess'), /Roles: \[!Ref ObservationInspectRole\]/);
});

test('the response roles reach the observations bucket only under responses/', () => {
  const s3 = responseStatements().filter((s) => /\bs3:/.test(s.body.split('Resource')[0]));
  assert.deepEqual(s3.map((s) => `${s.owner}/${s.sid}`).sort(), [
    'ObservationInspectRole/ObservationRead',
    'ResponsesRole/ObservationList',
    'ResponsesRole/ObservationObjects',
    'ResponsesSweepRole/ObservationDelete',
    'ResponsesSweepRole/ObservationList',
  ]);
  for (const s of s3) {
    const resources = [...s.body.matchAll(/!Sub (arn:\S+)/g)].map((m) => m[1]);
    assert.ok(resources.length > 0, s.sid);
    if (s.sid === 'ObservationList') {
      // Listing is bucket-level, so it is limited by prefix instead (the sweep's deletes; the API telling a missing
      // upload from a forbidden one, T-124).
      assert.deepEqual(resources, [BUCKET_ARN]);
      assert.match(s.body, /Action: s3:ListBucket\s*\n/);
      assert.match(s.body, /StringLike:\s*\n\s*s3:prefix: \['responses\/\*'\]/);
    } else {
      assert.deepEqual(resources, [`${BUCKET_ARN}/responses/*`], `${s.owner}/${s.sid}`);
    }
  }
  // Inspection only reads; the sweep never reads contents; only the API writes.
  const inspect = s3.find((s) => s.sid === 'ObservationRead')!;
  assert.match(inspect.body, /Action: s3:GetObject\s*\n/);
  const del = s3.find((s) => s.sid === 'ObservationDelete')!;
  assert.match(del.body, /Action: \[s3:DeleteObject, s3:AbortMultipartUpload\]/);
  assert.doesNotMatch(s3.filter((s) => s.owner !== 'ResponsesRole').map((s) => s.body).join('\n'), /s3:PutObject/);
});

test('the response roles use the observations key only through S3 and for this bucket; the sweep not at all', () => {
  const onKey = responseStatements().filter((s) => /!GetAtt ObservationsKey\.Arn/.test(s.body));
  assert.deepEqual(onKey.map((s) => s.owner), KEY_ACCESS);
  for (const s of onKey) {
    assert.match(s.body, /kms:ViaService: !Sub s3\.\$\{AWS::Region\}\.amazonaws\.com/);
    assert.match(s.body, /kms:EncryptionContext:aws:s3:arn:/);
  }
  assert.match(onKey[0].body, /Action: \[kms:GenerateDataKey, kms:Decrypt\]/);
  assert.match(onKey[1].body, /Action: kms:Decrypt\s*\n/);
  for (const role of RESPONSE_ROLES) {
    // Within the roles, KMS is only the data key through DynamoDB (the tables).
    for (const s of roleStatements(role).filter((st) => /\bkms:/.test(st.body))) {
      assert.equal(s.sid, 'TableEncryptionViaDynamoDB', `${role}/${s.sid}`);
      assert.match(s.body, /kms:ViaService: !Sub dynamodb\./);
    }
  }
  // The key policy: account administration, then the two functions through S3 for this bucket.
  const key = resource('ObservationsKey');
  assert.match(key, /EnableKeyRotation: true/);
  assert.deepEqual(statements(key).map((s) => s.sid), ['EnableAccountIAMPermissions', 'ResponsesFunctionViaS3', 'InspectFunctionViaS3']);
  const [, api, inspect] = statements(key);
  assert.match(api.body, /AWS: !GetAtt ResponsesRole\.Arn/);
  assert.match(api.body, /Action: \[kms:GenerateDataKey, kms:Decrypt\]/);
  assert.match(inspect.body, /AWS: !GetAtt ObservationInspectRole\.Arn/);
  assert.match(inspect.body, /Action: kms:Decrypt\s*\n/);
  for (const s of [api, inspect]) {
    assert.match(s.body, /kms:ViaService: !Sub s3\.\$\{AWS::Region\}\.amazonaws\.com/);
    assert.deepEqual([...s.body.matchAll(/- !Sub (arn:\S+)/g)].map((m) => m[1]), [BUCKET_ARN, `${BUCKET_ARN}/responses/*`]);
  }
  assert.doesNotMatch(key, /ResponsesSweepRole/);
  assert.match(resource('ObservationsKeyAlias'), /AliasName: alias\/observatorygrid-observations\s*\n/);
});

test('the response roles reach their tables only in their partitions, without Scan or batch writes', () => {
  // The responses API (T-072) also reads the license grantees (a display name, the owner's applications) and writes
  // moderation audit entries; each of those is checked on its own below.
  // The sweep (T-074) reads the request owner's email address for the retention warning: one GetItem, checked below.
  const extra: Record<string, string[]> = { ResponsesRole: ['ProfileTable', 'ApplicationsTable', 'AuthzTable'], ResponsesSweepRole: ['ProfileTable'] };
  for (const role of RESPONSE_ROLES) {
    const sts = roleStatements(role);
    for (const s of sts) {
      assert.doesNotMatch(s.body, /dynamodb:Scan|dynamodb:Batch|PartiQL/, `${role}/${s.sid}`);
      for (const [, table] of s.body.matchAll(/!GetAtt (\w+Table)\.Arn/g)) {
        assert.ok(['ResponsesTable', 'RequestsTable', 'UsageTable', ...(extra[role] ?? [])].includes(table), `${role}/${s.sid}: ${table}`);
        if (table === 'UsageTable' || (extra[role] ?? []).includes(table)) continue;
        assert.match(s.body, /ForAllValues:StringLike:\s*\n\s*dynamodb:LeadingKeys: \['REQ#\*'(, 'OBS#\*')?\]/, `${role}/${s.sid}`);
      }
    }
    // RequestsTable is read-only, except the API's count of submitted responses on a commitment: that attribute only.
    for (const s of sts.filter((st) => /RequestsTable/.test(st.body))) {
      if (role === 'ResponsesRole' && s.sid === 'CommitmentResponsesCount') {
        assert.match(s.body, /Action: dynamodb:UpdateItem\s*\n/);
        assert.match(s.body, /ForAllValues:StringEquals:\s*\n\s*dynamodb:Attributes: \[pk, sk, responses\]/);
        assert.match(s.body, /'Null':\s*\n\s*dynamodb:Attributes: 'false'/);
        continue;
      }
      assert.doesNotMatch(s.body, /PutItem|UpdateItem|DeleteItem/, `${role}/${s.sid}`);
    }
  }
  // The API's extra reads and its audit entries.
  const api = (sid: string) => roleStatements('ResponsesRole').find((st) => st.sid === sid)!.body;
  const onTable = (table: string) => roleStatements('ResponsesRole').filter((st) => new RegExp(`!GetAtt ${table}\\.Arn`).test(st.body)).map((st) => st.sid);
  assert.deepEqual(onTable('ProfileTable'), ['ProfileRead']);
  assert.match(api('ProfileRead'), /Action: dynamodb:GetItem\s*\n/);
  assert.deepEqual(onTable('ApplicationsTable'), ['ApplicationsRead']);
  assert.match(api('ApplicationsRead'), /Action: dynamodb:Query\s*\n[\s\S]*dynamodb:LeadingKeys: \['USER#\*'\]/);
  assert.deepEqual(onTable('AuthzTable'), ['AuthzAuditEntries']);
  assert.match(api('AuthzAuditEntries'), /Action: dynamodb:PutItem\s*\n[\s\S]*dynamodb:LeadingKeys: \['AUDIT#\*'\][\s\S]*dynamodb:Attributes: \[pk, sk, at, actorSub, action, target, targetSub, before, after\]/);
  assert.doesNotMatch(roleStatements('ObservationInspectRole').map((st) => st.body).join('\n'), /ProfileTable|ApplicationsTable|AuthzTable/);
  assert.doesNotMatch(roleStatements('ResponsesSweepRole').map((st) => st.body).join('\n'), /ApplicationsTable|AuthzTable/);
  const sweepProfile = roleStatements('ResponsesSweepRole').filter((st) => /ProfileTable/.test(st.body));
  assert.deepEqual(sweepProfile.map((st) => st.sid), ['ProfileRead']);
  assert.match(sweepProfile[0].body, /Action: dynamodb:GetItem\s*\n\s*Resource: !GetAtt ProfileTable\.Arn\n/);
  const indexes = (role: string) => roleStatements(role).flatMap((s) => [...s.body.matchAll(/(\w+Table)\.Arn\}\/index\/([\w-]+)/g)].map((m) => `${m[1]}/${m[2]}`));
  assert.deepEqual(indexes('ResponsesRole'), ['ResponsesTable/by-observer']);
  assert.deepEqual(indexes('ObservationInspectRole'), []);
  // The sweep's weekly quota check (T-124) lists an observer's responses.
  assert.deepEqual(indexes('ResponsesSweepRole'), ['ResponsesTable/by-retention', 'ResponsesTable/by-observer']);
  // Inspection only updates items (§8); it never puts or deletes. It reads (GetItem, and Query of a response's upload
  // reservations, T-074) and updates in REQ# partitions only.
  assert.doesNotMatch(roleStatements('ObservationInspectRole').map((s) => s.body).join('\n'), /PutItem|DeleteItem/);
  const inspectTable = roleStatements('ObservationInspectRole').find((s) => s.sid === 'ResponseFiles')!.body;
  assert.match(inspectTable, /Action: \[dynamodb:GetItem, dynamodb:Query, dynamodb:UpdateItem\]/);
  assert.match(inspectTable, /dynamodb:LeadingKeys: \['REQ#\*'\]\n/);
});

test('account erasure (AuthRole) reaches responses only to delete, pseudonymize and release quota, and S3 only to delete under responses/', () => {
  const auth = roleStatements('AuthRole');
  const on = (re: RegExp) => auth.filter((st) => re.test(st.body)).map((st) => st.sid);
  assert.deepEqual(on(/ResponsesTable/), ['ErasureResponses', 'ErasureResponsesByObserver', 'ErasureResponsesRewrite', 'ErasureCommentsRewrite', 'ErasureResponseQuotas']);
  const body = (sid: string) => auth.find((st) => st.sid === sid)!.body;
  assert.match(body('ErasureResponses'), /Action: \[dynamodb:Query, dynamodb:DeleteItem\][\s\S]*dynamodb:LeadingKeys: \['REQ#\*', 'OBS#\*'\]/);
  assert.match(body('ErasureResponsesByObserver'), /Action: dynamodb:Query\s*\n\s*Resource: !Sub \$\{ResponsesTable\.Arn\}\/index\/by-observer\n/);
  assert.match(body('ErasureResponsesRewrite'), /Action: dynamodb:PartiQLUpdate[\s\S]*dynamodb:LeadingKeys: \['REQ#\*'\][\s\S]*dynamodb:Attributes: \[pk, sk, observerSub, observerName\][\s\S]*'Null':\s*\n\s*dynamodb:Attributes: 'false'/);
  assert.match(body('ErasureCommentsRewrite'), /Action: dynamodb:PartiQLUpdate[\s\S]*dynamodb:LeadingKeys: \['REQ#\*'\][\s\S]*dynamodb:Attributes: \[pk, sk, authorSub\][\s\S]*'Null':\s*\n\s*dynamodb:Attributes: 'false'/);
  assert.match(body('ErasureResponseQuotas'), /Action: dynamodb:UpdateItem[\s\S]*dynamodb:LeadingKeys: \['OBS#\*'\][\s\S]*dynamodb:Attributes: \[pk, sk, usedBytes, storedBytes, reservedBytes\][\s\S]*'Null':\s*\n\s*dynamodb:Attributes: 'false'/);
  assert.deepEqual(on(/\bs3:/), ['ErasureObservations']);
  assert.match(body('ErasureObservations'), /Action: \[s3:DeleteObject, s3:AbortMultipartUpload\]\s*\n\s*Resource: !Sub arn:\$\{AWS::Partition\}:s3:::observatorygrid-observations-\$\{AWS::AccountId\}-\$\{AWS::Region\}\/responses\/\*\n/);
  // No read of objects and no use of the observations key.
  assert.doesNotMatch(auth.map((st) => st.body).join('\n'), /s3:GetObject|ObservationsKey/);
});

test('ResponsesTable: the design\'s keys and indexes, the data key, PITR, retained', () => {
  const table = resource('ResponsesTable');
  assert.match(table, /DeletionPolicy: Retain/);
  assert.match(table, /KMSMasterKeyId: !Ref DataKey/);
  assert.match(table, /PointInTimeRecoveryEnabled: true/);
  assert.match(table, /DeletionProtectionEnabled: true/);
  const gsis = [...table.matchAll(/IndexName: ([\w-]+)\s*\n\s*KeySchema:\s*\n\s*- AttributeName: (\w+)\s*\n\s*KeyType: HASH\s*\n\s*- AttributeName: (\w+)/g)].map((m) => m.slice(1).join(' '));
  assert.deepEqual(gsis, ['by-observer observerSub createdAt', 'by-retention retainBucket retainUntil']);
});

test('the observations bucket is private, KMS-encrypted with its own key, TLS-only, and aborts stale uploads', () => {
  const bucket = resource('ObservationsBucket');
  assert.match(bucket, new RegExp(`BucketName: !Sub ${BUCKET_NAME.replace(/[$.{}]/g, '\\$&')}\\s*\\n`));
  for (const flag of ['BlockPublicAcls', 'BlockPublicPolicy', 'IgnorePublicAcls', 'RestrictPublicBuckets']) {
    assert.match(bucket, new RegExp(`${flag}: true\\s*\\n`), flag);
  }
  assert.match(bucket, /ObjectOwnership: BucketOwnerEnforced/);
  assert.match(bucket, /BucketKeyEnabled: true/);
  assert.match(bucket, /SSEAlgorithm: aws:kms\s*\n\s*KMSMasterKeyID: !GetAtt ObservationsKey\.Arn/);
  assert.doesNotMatch(bucket, /IntelligentTiering|Transitions?:|VersioningConfiguration|AccessControl:|WebsiteConfiguration/);
  assert.match(bucket, /AbortIncompleteMultipartUpload:\s*\n\s*DaysAfterInitiation: 7\s*\n/);
  // Inspection on arrival, for responses/ only.
  assert.match(bucket, /Event: s3:ObjectCreated:\*\s*\n\s*Function: !GetAtt ObservationInspectFunction\.Arn/);
  assert.match(bucket, /Name: prefix\s*\n\s*Value: responses\/\s*\n/);

  const policy = resource('ObservationsBucketPolicy');
  assert.match(policy, /Bucket: !Ref ObservationsBucket/);
  const sts = statements(policy);
  assert.deepEqual(sts.map((s) => s.sid), ['RequireTLS']);
  assert.match(sts[0].body, /Effect: Deny/);
  assert.match(sts[0].body, /aws:SecureTransport: 'false'/);
  assert.match(sts[0].body, /- !GetAtt ObservationsBucket\.Arn\s*\n\s*- !Sub \$\{ObservationsBucket\.Arn\}\/\*/);
  assert.doesNotMatch(policy, /Effect: Allow/);
});

test('the observations bucket\'s CORS allows PUT only, from https://<DomainName> only', () => {
  const bucket = resource('ObservationsBucket');
  const rules = bucket.slice(bucket.indexOf('CorsRules:'), bucket.indexOf('NotificationConfiguration:')).replace(/^\s*#.*\n/gm, '');
  assert.equal([...rules.matchAll(/AllowedMethods:/g)].length, 1, 'one CORS rule');
  assert.match(rules, /AllowedMethods: \[PUT\]\s*\n/);
  assert.match(rules, /AllowedOrigins:\s*\n\s*- !Sub https:\/\/\$\{DomainName\}\s*\n(?!\s*- )/);
  assert.doesNotMatch(rules, /'\*'|"\*"|: \*/);
  assert.match(rules, /AllowedHeaders: \[Content-Type, Content-Length\]\s*\n/);
  assert.match(rules, /ExposedHeaders: \[ETag\]\s*\n/);
  assert.match(rules, /MaxAge: 3600\s*\n/);
});

test('only the observations bucket may invoke the inspect function, and only it on S3', () => {
  const fromS3 = lambdaPermissions().filter(([, , body]) => /Principal: s3\.amazonaws\.com/.test(body));
  assert.deepEqual(fromS3.map(([, name]) => name), ['ObservationInspectInvokePermission']);
  const body = fromS3[0][2];
  assert.match(body, /FunctionName: !Ref ObservationInspectFunction/);
  assert.match(body, /SourceAccount: !Ref AWS::AccountId/);
  assert.equal(/SourceArn: !Sub (\S+)/.exec(body)?.[1], BUCKET_ARN);
  // The sweep runs on its own daily schedule.
  const rule = resource('ResponsesSweepSchedule');
  assert.match(rule, /ScheduleExpression: cron\(\d+ \d+ \* \* \? \*\)/);
  assert.match(rule, /Arn: !GetAtt ResponsesSweepFunction\.Arn/);
});
