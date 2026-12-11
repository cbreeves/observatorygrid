// SPDX-License-Identifier: Apache-2.0
// The response model (shared/responses/model.ts) and the license module (shared/legal/observationLicense.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  canTransition, cleanText, extensionOf, formatOf, MAX_FILES_PER_RESPONSE, MAX_NAME, MAX_RESPONSES_PER_COMMITMENT, OBSERVER_QUOTA_BYTES, PART_BYTES, RESPONSE_QUOTA_BYTES,
  RESPONSE_STATUSES, responseKey, responsePrefix, sanitizeGroup, sanitizeName, SINGLE_PUT_MAX_BYTES, STATUS_TRANSITIONS,
  uploadPlan, validateLinks, validateUpload,
} from '../responses/index.ts';
import { OBSERVATION_LICENSE, text, version } from '../legal/observationLicense.ts';

test('status transitions follow §3 and frame-analysis.md; removed and files-expired are final', () => {
  const path = ['draft', 'licensed', 'submitted', 'analyzing', 'analyzed', 'archived'] as const;
  for (let i = 0; i + 1 < path.length; i++) assert.ok(canTransition(path[i]!, path[i + 1]!), `${path[i]} → ${path[i + 1]}`);
  assert.ok(canTransition('analyzing', 'analysis-failed'));
  assert.ok(canTransition('analysis-failed', 'archived'));
  assert.ok(!canTransition('draft', 'submitted'));
  assert.ok(!canTransition('submitted', 'licensed'));
  assert.ok(!canTransition('licensed', 'files-expired'));
  assert.deepEqual(STATUS_TRANSITIONS.removed, []);
  assert.deepEqual(STATUS_TRANSITIONS['files-expired'], []);
  for (const s of RESPONSE_STATUSES) for (const t of STATUS_TRANSITIONS[s]) assert.ok(RESPONSE_STATUSES.includes(t));
});

test('names are sanitized: paths dropped, odd characters replaced, no leading dots', () => {
  assert.equal(sanitizeName('C:\\Users\\me\\M57_R_001.fits'), 'M57_R_001.fits');
  assert.equal(sanitizeName('../../etc/passwd.fits'), 'passwd.fits');
  assert.equal(sanitizeName('..fits'), 'fits');
  assert.equal(sanitizeName('.hidden.fits'), 'hidden.fits');
  assert.equal(sanitizeName('a<b>c|d"e*f?.fits'), 'a_b_c_d_e_f_.fits');
  assert.equal(sanitizeName('  M 57   R  +1.fit '), 'M 57 R +1.fit');
  assert.equal(sanitizeName('tab\there\nnew.fits'), 'tab here new.fits');
  assert.equal(sanitizeName('A\u030angstr\u00f6m.fits'), '\u00c5ngstr\u00f6m.fits'); // NFC
  assert.equal(sanitizeName('nul\u0000byte.fits'), 'nul_byte.fits');
  assert.equal(sanitizeName('emoji\u{1F52D}.fits'), 'emoji_.fits');
  assert.equal(sanitizeName('..'), '');
  assert.equal(sanitizeName(''), '');
});

test('groups: science is target or target/filter; others have no slash', () => {
  assert.equal(sanitizeGroup('science', ' M 57 / R '), 'M 57/R');
  assert.equal(sanitizeGroup('science', 'M57/R/extra'), 'M57/R extra');
  assert.equal(sanitizeGroup('science', 'M57/'), 'M57');
  assert.equal(sanitizeGroup('science', '../x'), '/x');
  assert.equal(sanitizeGroup('dark', '300s/-10C'), '300s -10C');
  assert.equal(sanitizeGroup('flat', '..'), '');
});

test('extensions and formats', () => {
  assert.equal(extensionOf('a.FITS.FZ'), '.fits.fz');
  assert.equal(extensionOf('a.fit.fz'), '.fit.fz');
  assert.equal(extensionOf('a.fz'), undefined);
  assert.equal(extensionOf('.fits'), undefined);
  assert.equal(extensionOf('a.exe'), undefined);
  assert.equal(formatOf('.fits.fz'), 'fits');
  assert.equal(formatOf('.fts'), 'fits');
  assert.equal(formatOf('.nef'), 'raw');
  assert.equal(formatOf('.ser'), 'ser');
  assert.equal(formatOf('.log'), 'text');
});

test('validateUpload: category, group, extension and mode rules', () => {
  const ok = validateUpload('frames', { category: 'science', group: 'M 57/R', name: 'light 001.fits', bytes: 1000 });
  assert.deepEqual(ok, { ok: true, value: { category: 'science', group: 'M 57/R', name: 'light 001.fits', extension: '.fits', format: 'fits', bytes: 1000, master: false } });

  const master = validateUpload('frames', { category: 'dark', group: '300s', name: 'MasterDark.xisf', bytes: 5, master: true });
  assert.ok(master.ok && master.value.master);

  const errs = (mode: 'zip' | 'frames', input: Parameters<typeof validateUpload>[1]) => {
    const r = validateUpload(mode, input);
    assert.ok(!r.ok, JSON.stringify(r));
    return r.errors;
  };
  assert.ok(errs('frames', { category: 'science', group: '', name: 'a.fits', bytes: 1 }).group);
  assert.ok(errs('frames', { category: 'science', group: '/R', name: 'a.fits', bytes: 1 }).group);
  assert.ok(errs('frames', { category: 'science', group: 'x'.repeat(81), name: 'a.fits', bytes: 1 }).group);
  assert.ok(errs('frames', { category: 'lights', group: '', name: 'a.fits', bytes: 1 }).category);
  assert.ok(errs('frames', { category: 'other', group: '', name: 'a.zip', bytes: 1 }).name);
  assert.ok(errs('frames', { category: 'science', group: 'M1', name: 'log.txt', bytes: 1 }).name);
  assert.ok(errs('frames', { category: 'science', group: 'M1', name: 'a.fits', bytes: 1, master: true }).master);
  assert.ok(errs('frames', { category: 'other', group: '', name: 'tool.exe', bytes: 1 }).name);
  assert.ok(errs('frames', { category: 'other', group: '', name: `${'a'.repeat(MAX_NAME)}.txt`, bytes: 1 }).name);
  assert.ok(errs('frames', { category: 'other', group: '', name: 'a.txt', bytes: 0 }).bytes);
  assert.ok(errs('frames', { category: 'other', group: '', name: 'a.txt', bytes: 1.5 }).bytes);
  assert.ok(errs('frames', { category: 'other', group: '', name: 'a.txt', bytes: RESPONSE_QUOTA_BYTES + 1 }).bytes);
  assert.ok(errs('zip', { category: 'other', group: '', name: 'a.fits', bytes: 1 }).name);

  const other = validateUpload('frames', { category: 'other', group: '', name: 'timing.csv', bytes: 1 });
  assert.ok(other.ok && other.value.group === '');
  const z = validateUpload('zip', { category: 'ignored', group: 'ignored', name: 'My Night.ZIP', bytes: 10 });
  assert.ok(z.ok);
  assert.deepEqual([z.value.category, z.value.group, z.value.name, z.value.format], ['archive', '', 'archive.zip', 'zip']);
});

test('S3 keys follow §3 and refuse unsanitized parts', () => {
  assert.equal(responseKey('req1', 'resp_2', 'science', 'M 57/R', 'f-3', 'light 001.fits'), 'responses/req1/resp_2/science/M 57/R/f-3-light 001.fits');
  assert.equal(responseKey('req1', 'resp_2', 'bias', '', 'f-3', 'b.fits'), 'responses/req1/resp_2/bias/_/f-3-b.fits');
  assert.equal(responseKey('r', 's', 'archive', '', 'f', 'archive.zip'), 'responses/r/s/archive/_/f-archive.zip');
  assert.equal(responsePrefix('r', 's'), 'responses/r/s/');
  assert.throws(() => responseKey('../x', 's', 'bias', '', 'f', 'a.fits'));
  assert.throws(() => responseKey('r', 's', 'bias', '', 'f/g', 'a.fits'));
  assert.throws(() => responseKey('r', 's', 'bias', '..', 'f', 'a.fits'));
  assert.throws(() => responseKey('r', 's', 'science', 'a/b/c', 'f', 'a.fits'));
  assert.throws(() => responseKey('r', 's', 'bias', '', 'f', '../a.fits'));
  assert.throws(() => responsePrefix('', 's'));
});

test('quotas and upload plans', () => {
  assert.equal(RESPONSE_QUOTA_BYTES, 200 * 1024 ** 3);
  assert.equal(OBSERVER_QUOTA_BYTES, 1024 ** 4);
  // Item counts (T-124): the API enforces them and the UI shows them.
  assert.equal(MAX_RESPONSES_PER_COMMITMENT, 20);
  assert.equal(MAX_FILES_PER_RESPONSE, 10_000);
  assert.deepEqual(uploadPlan(SINGLE_PUT_MAX_BYTES, 'fits'), { kind: 'put' });
  assert.deepEqual(uploadPlan(SINGLE_PUT_MAX_BYTES + 1, 'fits'), { kind: 'multipart', partBytes: PART_BYTES, parts: 2 });
  assert.deepEqual(uploadPlan(10, 'zip'), { kind: 'multipart', partBytes: PART_BYTES, parts: 1 });
  assert.ok((uploadPlan(RESPONSE_QUOTA_BYTES, 'ser') as { parts: number }).parts <= 10_000);
});

test('notes, comments and links', () => {
  assert.deepEqual(cleanText('  a\r\nb\u0007 ', 4000, true), { ok: true, value: 'a\nb' });
  assert.equal(cleanText('   ', 4000, true).ok, false);
  assert.equal(cleanText('x'.repeat(4001), 4000, false).ok, false);
  assert.deepEqual(cleanText(undefined, 4000, false), { ok: true, value: '' });
  assert.equal(cleanText(5, 4000, false).ok, false);
  assert.deepEqual(validateLinks([{ label: ' AAVSO ', url: 'https://www.aavso.org/x' }]), { ok: true, value: [{ label: 'AAVSO', url: 'https://www.aavso.org/x' }] });
  const bad = validateLinks([{ url: 'http://x' }, { url: 'javascript:alert(1)' }, null]);
  assert.ok(!bad.ok && Object.keys(bad.errors).length === 3);
  assert.equal(validateLinks(Array(11).fill({ url: 'https://a' })).ok, false);
});

test('the Observation License module carries version, date and the §9.1 text, approved (T-069, T-077)', () => {
  assert.equal(version, '2026-12-09');
  assert.equal(OBSERVATION_LICENSE.effective, '2026-12-10');
  assert.equal(OBSERVATION_LICENSE.draft, false);
  assert.ok(text.startsWith('Observation License'));
  for (const s of ['non-commercial purposes only', 'File headers.', 'No warranty.', 'one year after the request closes']) assert.ok(text.includes(s), s);
  assert.ok(!text.includes('**'));
});
