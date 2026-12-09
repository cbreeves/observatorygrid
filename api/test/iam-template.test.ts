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
