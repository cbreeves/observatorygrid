// SPDX-License-Identifier: Apache-2.0
// What changed in a published request (shared/requests/changes.ts, T-132): the list a re-check shows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CHANGES_LIMIT, diffRequest, mergeChanges, VALUE_LIMIT, type RequestChange, type RequestInput } from '../requests/index.ts';

type Material = Pick<RequestInput, 'targets' | 'time' | 'constraints' | 'location' | 'requirements'>;

const base = (): Material => ({
  targets: [{ name: 'WASP-12', raDeg: 97.6, decDeg: 29.7 }],
  time: { mode: 'asap', withinHours: 24, untilUtc: '2026-12-20T00:00:00Z' },
  constraints: { minAltitudeDeg: 30, darkness: 'nautical' },
  requirements: [{ key: 'apertureMin', value: { mm: 200 }, strength: 'hard' }],
});

test('no change, no entries', () => {
  assert.deepEqual(diffRequest(base(), base()), []);
});

test('each field and key: added, removed and changed, with small values', () => {
  const after: Material = {
    targets: [{ name: 'WASP-12', raDeg: 97.6, decDeg: 29.8 }, { name: 'HAT-P-7', raDeg: 292.2, decDeg: 47.97 }],
    time: { mode: 'asap', withinHours: 48, untilUtc: '2026-12-20T00:00:00Z' },
    constraints: { darkness: 'astronomical', moonMinSepDeg: 30 },
    location: { region: { latMin: 40, latMax: 60, lonMin: -10, lonMax: 10 } },
    requirements: [{ key: 'mono', value: true, strength: 'preferred' }],
  };
  assert.deepEqual(diffRequest(base(), after), [
    { field: 'targets', key: 'WASP-12', change: 'changed', before: { name: 'WASP-12', raDeg: 97.6, decDeg: 29.7 }, after: { name: 'WASP-12', raDeg: 97.6, decDeg: 29.8 } },
    { field: 'targets', key: 'HAT-P-7', change: 'added', after: { name: 'HAT-P-7', raDeg: 292.2, decDeg: 47.97 } },
    { field: 'time', change: 'changed', before: base().time, after: after.time },
    { field: 'constraints', key: 'minAltitudeDeg', change: 'removed', before: 30 },
    { field: 'constraints', key: 'darkness', change: 'changed', before: 'nautical', after: 'astronomical' },
    { field: 'constraints', key: 'moonMinSepDeg', change: 'added', after: 30 },
    { field: 'location', key: 'region', change: 'added', after: { latMin: 40, latMax: 60, lonMin: -10, lonMax: 10 } },
    { field: 'requirements', key: 'apertureMin', change: 'removed', before: { value: { mm: 200 }, strength: 'hard' } },
    { field: 'requirements', key: 'mono', change: 'added', after: { value: true, strength: 'preferred' } },
  ]);
});

test('a strength change alone is a change', () => {
  const after = { ...base(), requirements: [{ key: 'apertureMin', value: { mm: 200 }, strength: 'preferred' }] } as Material;
  assert.deepEqual(diffRequest(base(), after), [
    { field: 'requirements', key: 'apertureMin', change: 'changed', before: { value: { mm: 200 }, strength: 'hard' }, after: { value: { mm: 200 }, strength: 'preferred' } },
  ]);
});

test('large values are left out; the change is still listed', () => {
  const centreLine = Array.from({ length: 100 }, (_, i) => ({ lat: i / 10, lon: i / 10 }));
  const after: Material = { ...base(), location: { path: { centreLine, halfWidthKm: 50 } } };
  const [c] = diffRequest(base(), after);
  assert.deepEqual(c, { field: 'location', key: 'path', change: 'added' });
  assert.ok(JSON.stringify({ centreLine, halfWidthKm: 50 }).length > VALUE_LIMIT);
});

test('targets with the same name pair in order', () => {
  const t = (decDeg: number) => ({ name: 'Twin', raDeg: 1, decDeg });
  const before = { ...base(), targets: [t(1), t(2)] };
  const after = { ...base(), targets: [t(1), t(3), t(4)] };
  assert.deepEqual(diffRequest(before, after).map((c) => `${c.key}/${c.change}`), ['Twin/changed', 'Twin/added']);
});

test('the list is bounded', () => {
  const targets = (n: number) => Array.from({ length: n }, (_, i) => ({ name: `T${i}`, raDeg: 1, decDeg: 1 }));
  assert.equal(diffRequest({ ...base(), targets: targets(0) }, { ...base(), targets: targets(CHANGES_LIMIT + 10) }).length, CHANGES_LIMIT);
});

test('merging: first before, last after; added then removed and changed back drop out; field order', () => {
  const earlier: RequestChange[] = [
    { field: 'constraints', key: 'darkness', change: 'changed', before: 'nautical', after: 'astronomical' },
    { field: 'constraints', key: 'minAltitudeDeg', change: 'changed', before: 30, after: 40 },
    { field: 'requirements', key: 'mono', change: 'added', after: { value: true, strength: 'hard' } },
    { field: 'location', key: 'region', change: 'removed', before: { latMin: 0, latMax: 1, lonMin: 0, lonMax: 1 } },
  ];
  const later: RequestChange[] = [
    { field: 'targets', key: 'X', change: 'added', after: { name: 'X', raDeg: 1, decDeg: 1 } },
    { field: 'constraints', key: 'darkness', change: 'changed', before: 'astronomical', after: 'any' },
    { field: 'constraints', key: 'minAltitudeDeg', change: 'changed', before: 40, after: 30 },
    { field: 'requirements', key: 'mono', change: 'removed', before: { value: true, strength: 'hard' } },
    { field: 'location', key: 'region', change: 'added', after: { latMin: 5, latMax: 6, lonMin: 0, lonMax: 1 } },
  ];
  assert.deepEqual(mergeChanges(earlier, later), [
    { field: 'targets', key: 'X', change: 'added', after: { name: 'X', raDeg: 1, decDeg: 1 } },
    { field: 'constraints', key: 'darkness', change: 'changed', before: 'nautical', after: 'any' },
    { field: 'location', key: 'region', change: 'changed', before: { latMin: 0, latMax: 1, lonMin: 0, lonMax: 1 }, after: { latMin: 5, latMax: 6, lonMin: 0, lonMax: 1 } },
  ]);
});

test('merging keeps a change whose values were too large to compare', () => {
  const earlier: RequestChange[] = [{ field: 'time', change: 'changed' }];
  const later: RequestChange[] = [{ field: 'time', change: 'changed', before: 'small', after: 'small again' }];
  assert.deepEqual(mergeChanges(earlier, later), [{ field: 'time', change: 'changed', after: 'small again' }]);
});
