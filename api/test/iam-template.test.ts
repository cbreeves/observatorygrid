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
  for (const s of sts) {
    for (const [, table] of s.body.matchAll(/!GetAtt (\w+Table)\.Arn/g)) {
      assert.ok(['RequestsTable', 'EquipmentTable', 'ProfileTable', 'ApplicationsTable', 'AuthzTable', 'UsageTable'].includes(table), `${s.sid}: ${table}`);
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
  const permissions = [...template.matchAll(/\n {2}(\w+):\n {4}Type: AWS::Lambda::Permission\n([\s\S]*?)(?=\n {2}\w+:\n|\nOutputs:)/g)];
  const fromEvents = permissions.filter(([, , body]) => /Principal: events\.amazonaws\.com/.test(body));
  assert.deepEqual(fromEvents.map(([, name]) => name), ['RequestsScheduleInvokePermission']);
  assert.match(fromEvents[0][2], /FunctionName: !Ref RequestsFunction/);
  assert.match(fromEvents[0][2], /SourceArn: !GetAtt RequestsExpirySchedule\.Arn/);
});
