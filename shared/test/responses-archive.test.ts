// SPDX-License-Identifier: Apache-2.0
// The archive (docs/design/frame-analysis.md §4, T-083) is written by the analysis image's Python and deleted by the
// API: both must name the same objects. Its LICENSE.txt comes from a copy of the Observation License text in the
// image, one file per version, which must match the text recorded here for the current version.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ARCHIVE_OBJECT_NAMES, archiveKeys } from '../responses/index.ts';
import { OBSERVATION_LICENSE } from '../legal/observationLicense.ts';

const analysis = (path: string) => fileURLToPath(new URL(`../../analysis/frame_analysis/${path}`, import.meta.url));

test('the archive object names match analysis/frame_analysis/archive.py', () => {
  const source = readFileSync(analysis('archive.py'), 'utf8');
  const tar = /^ARCHIVE_TAR = "([^"]+)"$/m.exec(source)?.[1];
  const side = /^SIDE_FILES = \(([^)]*)\)$/m.exec(source)?.[1];
  assert.ok(tar && side, 'ARCHIVE_TAR and SIDE_FILES found');
  const names = [tar, ...[...side.matchAll(/"([^"]+)"/g)].map((m) => m[1])];
  assert.deepEqual(names, [...ARCHIVE_OBJECT_NAMES]);
});

test('archive keys sit directly under the response prefix, never where a file is stored', () => {
  const keys = archiveKeys('r1', 's1');
  assert.deepEqual(keys, ARCHIVE_OBJECT_NAMES.map((n) => `responses/r1/s1/${n}`));
  // Files are `<category>/<group>/<fileId>-<name>`: always two more path segments.
  for (const k of keys) assert.equal(k.split('/').length, 4);
  assert.throws(() => archiveKeys('../x', 's1'));
});

test('the image\'s copy of the current Observation License text is the same text', () => {
  const copy = readFileSync(analysis(`licenses/observation-license-${OBSERVATION_LICENSE.version}.txt`), 'utf8');
  assert.equal(copy, `${OBSERVATION_LICENSE.text}\n`);
});
