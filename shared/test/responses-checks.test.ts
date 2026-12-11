// SPDX-License-Identifier: Apache-2.0
// Inspection checks against the request (shared/responses/checks.ts) and canSubmit.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  canSubmit, checkFile, filterKindsOf, frameTypeOf, nightPeriod, parseDateObs,
  type CheckContext, type HeaderProperties, type Inspection, type ZipSummary,
} from '../responses/index.ts';
import type { Requirement } from '../requests/index.ts';

const requirements: Requirement[] = [
  { key: 'filters', value: { match: 'any-of', kinds: ['johnson-V', 'R'] }, strength: 'hard' },
  { key: 'maxExposure', value: { s: 120 }, strength: 'hard' },
];
const windows: CheckContext = {
  request: { time: { mode: 'windows', windows: [{ startUtc: '2026-12-20T21:00:00Z', endUtc: '2026-12-21T01:00:00Z' }] }, requirements },
  night: { kind: 'window', index: 0 },
};
const fits = (properties: HeaderProperties, presence = { hasLocation: false, hasObserver: false }): Inspection =>
  ({ status: 'ok', format: 'fits', properties, ...presence });
const codes = (category: Parameters<typeof checkFile>[0]['category'], ins: Inspection, ctx = windows) =>
  checkFile({ category, inspection: ins }, ctx).map((w) => w.code);

test('frame types from IMAGETYP', () => {
  assert.equal(frameTypeOf('Light Frame'), 'science');
  assert.equal(frameTypeOf('LIGHT'), 'science');
  assert.equal(frameTypeOf('object'), 'science');
  assert.equal(frameTypeOf('Bias Frame'), 'bias');
  assert.equal(frameTypeOf('Offset'), 'bias');
  assert.equal(frameTypeOf('zero'), 'bias');
  assert.equal(frameTypeOf('Master Dark'), 'dark');
  assert.equal(frameTypeOf('Flat Field'), 'flat');
  assert.equal(frameTypeOf('DarkFlat'), 'dark-flat');
  assert.equal(frameTypeOf('Flat Dark'), 'dark-flat');
  assert.equal(frameTypeOf('test'), undefined);
});

test('filter names map to request filter kinds', () => {
  assert.deepEqual(filterKindsOf('V'), ['johnson-V']);
  assert.deepEqual(filterKindsOf("Sloan r'"), ['sloan-r']);
  assert.ok(filterKindsOf('Red').includes('R'));
  assert.ok(filterKindsOf('H-alpha').includes('Ha'));
  assert.ok(filterKindsOf('Lum').includes('L'));
  assert.ok(filterKindsOf('OIII').includes('OIII'));
  assert.deepEqual(filterKindsOf('Wratten 25'), []);
});

test('DATE-OBS parsing: FITS dates without a zone are UTC; dates without a time are not checked', () => {
  assert.equal(parseDateObs('2026-12-20T22:00:00'), Date.parse('2026-12-20T22:00:00Z'));
  assert.equal(parseDateObs('2026-12-20T22:00:00.123456'), Date.parse('2026-12-20T22:00:00.123Z'));
  assert.equal(parseDateObs('2026-12-20T22:00:00Z'), Date.parse('2026-12-20T22:00:00Z'));
  assert.equal(parseDateObs('2026-12-20'), undefined);
  assert.equal(parseDateObs('20/12/26'), undefined);
  assert.equal(parseDateObs('2026-13-45T99:00:00'), undefined);
});

test('night periods: a window with slack; a date noon to noon with or without the longitude', () => {
  assert.deepEqual(nightPeriod(windows), { start: Date.parse('2026-12-20T20:30:00Z'), end: Date.parse('2026-12-21T01:30:00Z') });
  const date: CheckContext = { ...windows, night: { kind: 'date', date: '2026-12-20' } };
  assert.deepEqual(nightPeriod(date), { start: Date.parse('2026-12-20T00:00:00Z'), end: Date.parse('2026-12-22T00:00:00Z') });
  assert.deepEqual(nightPeriod({ ...date, lonDeg: -90 }), { start: Date.parse('2026-12-20T17:00:00Z'), end: Date.parse('2026-12-21T19:00:00Z') });
  assert.equal(nightPeriod({ ...windows, night: { kind: 'window', index: 3 } }), undefined);
  assert.equal(nightPeriod({ ...windows, night: { kind: 'date', date: 'soon' } }), undefined);
});

test('a matching science frame has no warnings', () => {
  assert.deepEqual(codes('science', fits({ imageType: 'Light', filter: 'V', exposureS: 120, dateObs: '2026-12-20T22:00:00' })), []);
});

test('header type vs category, filter, exposure and date warnings', () => {
  assert.deepEqual(codes('dark', fits({ imageType: 'Light' })), ['type-mismatch']);
  assert.deepEqual(codes('dark', fits({ imageType: 'Master Dark' })), []);
  assert.deepEqual(codes('other', fits({ imageType: 'Light' })), []);
  assert.deepEqual(codes('science', fits({ filter: 'B' })), ['filter-not-requested']);
  assert.deepEqual(codes('flat', fits({ filter: 'Wratten 25' })), ['filter-unknown']);
  assert.deepEqual(codes('dark', fits({ filter: 'B' })), []);
  assert.deepEqual(codes('science', fits({ exposureS: 180 })), ['exposure-too-long']);
  assert.deepEqual(codes('dark', fits({ exposureS: 180 })), []);
  assert.deepEqual(codes('science', fits({ dateObs: '2026-12-21T03:00:00' })), ['date-outside-night']);
  assert.deepEqual(codes('bias', fits({ dateObs: '2026-12-21T03:00:00' })), ['date-outside-night']);

  const dateNight: CheckContext = { ...windows, night: { kind: 'date', date: '2026-12-20' } };
  assert.deepEqual(codes('science', fits({ dateObs: '2026-12-21T03:00:00' }), dateNight), ['date-outside-windows']);
  assert.deepEqual(codes('dark', fits({ dateObs: '2026-12-21T03:00:00' }), dateNight), []);
  assert.deepEqual(codes('science', fits({ dateObs: '2026-12-23T03:00:00' }), dateNight), ['date-outside-night']);

  const w = checkFile({ category: 'dark', inspection: fits({ imageType: 'Light Frame' }) }, windows)[0]!;
  assert.equal(w.message, 'The header says this is a science (light) frame ("Light Frame"), but it was uploaded as a dark frame.');
  assert.equal(w.blocking, false);
});

test('no requirement, no check', () => {
  const ctx: CheckContext = { ...windows, request: { ...windows.request, requirements: [] } };
  assert.deepEqual(codes('science', fits({ filter: 'B', exposureS: 999 }), ctx), []);
});

test('location and observer presence are warned about', () => {
  const ws = checkFile({ category: 'science', inspection: fits({}, { hasLocation: true, hasObserver: true }) }, windows);
  assert.deepEqual(ws.map((w) => w.code), ['location-present', 'observer-present']);
  assert.ok(ws.every((w) => !w.blocking && w.message.includes('researcher')));
});

test('unreadable files and zip flags', () => {
  assert.deepEqual(codes('science', { status: 'error', format: 'fits', code: 'not-fits', message: 'x' }), ['unreadable']);
  const zipIns = (flags: ZipSummary['flags']): Inspection => ({ status: 'ok', format: 'zip', zip: { entries: 1, compressedBytes: 1, uncompressedBytes: 1, flags, flagged: [] } });
  const ws = checkFile({ category: 'archive', inspection: zipIns(['executable', 'high-ratio', 'unsafe-path', 'too-many-entries']) }, windows);
  assert.deepEqual(ws.map((w) => [w.code, w.blocking]), [
    ['zip-executable', true], ['zip-high-ratio', true], ['zip-unsafe-path', false], ['zip-too-many-entries', true],
  ]);
  assert.deepEqual(checkFile({ category: 'science' }, windows), []);
  assert.deepEqual(codes('other', { status: 'ok', format: 'text' }), []);
});

test('canSubmit: at least one file; no executables, high ratios or unchecked zips', () => {
  const zipFile = (flags: ZipSummary['flags'] | null, status: 'ok' | 'error' = 'ok') => ({
    name: 'archive.zip',
    inspection: flags === null ? undefined
      : status === 'error' ? ({ status: 'error', format: 'zip', code: 'corrupt', message: 'Damaged.' } as Inspection)
      : ({ status: 'ok', format: 'zip', zip: { entries: 1, compressedBytes: 1, uncompressedBytes: 1, flags, flagged: [] } } as Inspection),
  });
  assert.deepEqual(canSubmit([]), { ok: false, reasons: ['Upload at least one file.'] });
  assert.equal(canSubmit([zipFile([])]).ok, true);
  assert.equal(canSubmit([zipFile(['unsafe-path'])]).ok, true);
  assert.equal(canSubmit([{ name: 'a.fits', inspection: undefined }]).ok, true);
  assert.equal(canSubmit([{ name: 'a.fits', inspection: { status: 'error', format: 'fits', code: 'x', message: 'y' } }]).ok, true);
  for (const bad of [zipFile(['executable']), zipFile(['high-ratio']), zipFile(['too-many-entries']), zipFile(null), zipFile([], 'error')]) {
    const r = canSubmit([bad]);
    assert.equal(r.ok, false);
    assert.equal(r.reasons.length, 1);
  }
});

test('canRecheck: a failed inspection (none ten minutes after the upload, or unreadable) may be checked again', async () => {
  const { canRecheck, RECHECK_AFTER_MS } = await import('../responses/index.ts');
  const uploadedAt = '2026-12-10T12:00:00.000Z';
  const at = Date.parse(uploadedAt);
  assert.equal(canRecheck({ uploadedAt }, at + RECHECK_AFTER_MS - 1), false);
  assert.equal(canRecheck({ uploadedAt }, at + RECHECK_AFTER_MS), true);
  assert.equal(canRecheck({ uploadedAt: 'not a date' }, at + RECHECK_AFTER_MS), false);
  assert.equal(canRecheck({ uploadedAt, inspection: { status: 'error', format: 'zip', code: 'corrupt', message: 'x' } }, at), true);
  assert.equal(canRecheck({ uploadedAt, inspection: { status: 'ok', format: 'text' } as never }, at + RECHECK_AFTER_MS), false);
});
