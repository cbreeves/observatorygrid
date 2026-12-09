// SPDX-License-Identifier: Apache-2.0
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  canonicalIssueUrl,
  isRef,
  LIMITS,
  normalizeText,
  TOPIC_IDS,
  validateContact,
} from '../contact.ts';

const valid = { topic: 'bug', subject: 'The map is blank', message: 'Steps:\r\n1. open /map\r\n2. nothing', email: 'Ada@Example.test' };

test('topics are the six of the design, in order', () => {
  assert.deepEqual(TOPIC_IDS, ['help', 'bug', 'feedback', 'privacy', 'account', 'other']);
});

test('a valid form is normalized: CRLF to LF, trimmed, email lower-cased; optional fields absent', () => {
  const r = validateContact({ ...valid, subject: '  The map is blank  ' });
  assert.deepEqual(r, {
    ok: true,
    form: { topic: 'bug', subject: 'The map is blank', message: 'Steps:\n1. open /map\n2. nothing', email: 'ada@example.test' },
  });
});

test('name and technical details are kept when given', () => {
  const r = validateContact({ ...valid, name: 'Ada', details: { page: '/map', appVersion: '1.2.3', browser: 'Firefox 140', screen: '1920x1080' } });
  assert.ok(r.ok);
  assert.equal(r.form.name, 'Ada');
  assert.deepEqual(r.form.details, { page: '/map', appVersion: '1.2.3', browser: 'Firefox 140', screen: '1920x1080' });
  const empty = validateContact({ ...valid, name: '  ', details: {} });
  assert.ok(empty.ok);
  assert.equal(empty.form.name, undefined);
  assert.equal(empty.form.details, undefined);
});

test('every required field is reported at once', () => {
  const r = validateContact({});
  assert.equal(r.ok, false);
  assert.deepEqual(Object.keys(!r.ok ? r.errors : {}).sort(), ['email', 'message', 'subject', 'topic']);
});

test('limits are enforced at the boundary', () => {
  assert.ok(validateContact({ ...valid, subject: 'x'.repeat(LIMITS.subject) }).ok);
  assert.ok(validateContact({ ...valid, message: 'x'.repeat(LIMITS.message) }).ok);
  assert.ok(validateContact({ ...valid, name: 'x'.repeat(LIMITS.name) }).ok);
  for (const [field, max] of [['subject', LIMITS.subject], ['message', LIMITS.message], ['name', LIMITS.name]] as const) {
    const r = validateContact({ ...valid, [field]: 'x'.repeat(max + 1) });
    assert.equal(r.ok, false, field);
    assert.match(!r.ok ? r.errors[field] : '', /at most/);
  }
});

test('refused: unknown topic, bad email, non-text values, control characters, newlines in one-line fields', () => {
  const cases: [Record<string, unknown>, string][] = [
    [{ ...valid, topic: 'sales' }, 'topic'],
    [{ ...valid, topic: 'toString' }, 'topic'],
    [{ ...valid, email: 'not-an-email' }, 'email'],
    [{ ...valid, email: 'a@b' }, 'email'],
    [{ ...valid, email: 'a b@example.test' }, 'email'],
    [{ ...valid, email: `${'a'.repeat(250)}@example.test` }, 'email'],
    [{ ...valid, subject: 42 }, 'subject'],
    [{ ...valid, message: 'bell\u0007' }, 'message'],
    [{ ...valid, subject: 'two\nlines' }, 'subject'],
    [{ ...valid, name: 'tab\there' }, 'name'],
    [{ ...valid, details: 'page' }, 'details'],
    [{ ...valid, details: { page: '/x', cookies: 'a=b' } }, 'details'],
    [{ ...valid, details: { page: 'x'.repeat(LIMITS.detail + 1) } }, 'details'],
  ];
  for (const [body, field] of cases) {
    const r = validateContact(body);
    assert.equal(r.ok, false, JSON.stringify(body).slice(0, 80));
    assert.ok(!r.ok && r.errors[field], `${field}: ${JSON.stringify(body).slice(0, 80)}`);
  }
});

test('tabs and newlines are allowed in the message', () => {
  assert.ok(validateContact({ ...valid, message: 'a\tb\nc' }).ok);
  assert.equal(normalizeText('\r\n a\r\nb \r'), 'a\nb');
});

test('references look like C- and six Crockford base-32 characters', () => {
  assert.ok(isRef('C-7K2QXA'));
  for (const bad of ['C-7K2QX', 'C-7K2QXAB', 'c-7k2qxa', 'C-7K2QXI', 'C-7K2QXU', 'X-7K2QXA', 'C-7K2QX/', 42]) assert.equal(isRef(bad), false, String(bad));
});

test('issue URLs must be an issue of the configured repository, canonicalized', () => {
  const repo = 'cbreeves/observatorygrid';
  assert.equal(canonicalIssueUrl('https://github.com/cbreeves/observatorygrid/issues/12', repo), 'https://github.com/cbreeves/observatorygrid/issues/12');
  assert.equal(canonicalIssueUrl(' https://github.com/CBreeves/ObservatoryGrid/issues/7 ', repo), 'https://github.com/cbreeves/observatorygrid/issues/7');
  for (const bad of [
    'http://github.com/cbreeves/observatorygrid/issues/12',
    'https://github.com/someone/observatorygrid/issues/12',
    'https://github.com/cbreeves/other/issues/12',
    'https://github.com/cbreeves/observatorygrid/pull/12',
    'https://github.com/cbreeves/observatorygrid/issues/0',
    'https://github.com/cbreeves/observatorygrid/issues/12abc',
    'https://github.com/cbreeves/observatorygrid/issues/12?x=1',
    'https://github.com/cbreeves/observatorygrid/issues/12#c',
    'https://github.com/cbreeves/observatorygrid/issues/12/',
    'https://github.com.evil.test/cbreeves/observatorygrid/issues/12',
    'https://user@github.com/cbreeves/observatorygrid/issues/12',
    'https://github.com:443/cbreeves/observatorygrid/issues/12',
    'https://github.com/cbreeves/observatorygrid/issues/',
    'javascript:alert(1)',
    '',
    12,
    undefined,
  ]) {
    assert.equal(canonicalIssueUrl(bad, repo), undefined, String(bad));
  }
  assert.equal(canonicalIssueUrl('https://github.com/x/y/issues/1', 'not a repo'), undefined);
});
