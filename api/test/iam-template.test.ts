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
  // No other function may use the site-location purpose.
  const elsewhere = statements(template).filter((s) => /kms:EncryptionContext:purpose: site-location/.test(s.body));
  assert.deepEqual(elsewhere.map((s) => s.sid), ['SiteLocations']);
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
