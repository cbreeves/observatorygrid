// SPDX-License-Identifier: Apache-2.0
// The frame-analysis results schema (shared/responses/analysis.ts): the JSON Schema matches the TypeScript types,
// and the copy the Python package reads (analysis/frame_analysis/analysis.schema.json) is current.
// After changing analysis.ts: UPDATE_ANALYSIS_SCHEMA=1 npm --prefix api test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  ANALYSIS_CSV_COLUMNS, ANALYSIS_JSON_SCHEMA, ANALYSIS_SCHEMA_VERSION, type AnalysisDocument, type AnalysisRow,
  type AnalysisSummary,
} from '../responses/index.ts';

const COPY = fileURLToPath(new URL('../../analysis/frame_analysis/analysis.schema.json', import.meta.url));

type Schema = { $defs: Record<string, { required: string[]; properties: Record<string, unknown> }> };
const defs = (ANALYSIS_JSON_SCHEMA as unknown as Schema).$defs;

// Every key of the TypeScript interfaces, checked by the compiler in both directions.
const ROW_KEYS = {
  schemaVersion: 1, fileId: 1, entry: 1, part: 1, name: 1, group: 1, status: 1, reason: 1, frameType: 1, typeMethod: 1,
  sha256: 1, image: 1, science: 1, bias: 1, dark: 1, flat: 1, headerHints: 1, flags: 1,
} satisfies Record<keyof AnalysisRow, 1>;
const SUMMARY_KEYS = {
  schemaVersion: 1, rows: 1, analyzed: 1, failed: 1, skipped: 1, byType: 1, groups: 1, calibration: 1,
} satisfies Record<keyof AnalysisSummary, 1>;
const DOCUMENT_KEYS = { schemaVersion: 1, summary: 1, rows: 1 } satisfies Record<keyof AnalysisDocument, 1>;
const SCIENCE_KEYS = {
  starCount: 1, fwhmPx: 1, fwhmArcsec: 1, hfrPx: 1, eccentricity: 1, backgroundMedian: 1, backgroundNoise: 1,
  medianSnr: 1, saturatedFraction: 1, solve: 1,
} satisfies Record<keyof NonNullable<AnalysisRow['science']>, 1>;
const SOLVE_KEYS = {
  status: 1, reason: 1, hintSource: 1, raDeg: 1, decDeg: 1, rotationDeg: 1, scaleArcsecPerPx: 1, fovWidthDeg: 1,
  fovHeightDeg: 1, targetInField: 1,
} satisfies Record<keyof NonNullable<AnalysisRow['science']>['solve'], 1>;
const IMAGE_KEYS = {
  width: 1, height: 1, sampleType: 1, saturationAdu: 1, median: 1, mean: 1, std: 1, min: 1, max: 1,
} satisfies Record<keyof NonNullable<AnalysisRow['image']>, 1>;
const HINT_KEYS = { dateObs: 1, exposureSeconds: 1, filter: 1, imageType: 1, wcs: 1 } satisfies Record<keyof NonNullable<AnalysisRow['headerHints']>, 1>;

test('the JSON Schema lists exactly the properties of the TypeScript types, all required', () => {
  for (const [def, keys] of [
    ['row', ROW_KEYS], ['summary', SUMMARY_KEYS], ['document', DOCUMENT_KEYS], ['science', SCIENCE_KEYS],
    ['solve', SOLVE_KEYS], ['image', IMAGE_KEYS], ['headerHints', HINT_KEYS],
  ] as const) {
    const d = defs[def]!;
    assert.deepEqual([...d.required].sort(), Object.keys(keys).sort(), def);
    assert.deepEqual(Object.keys(d.properties).sort(), Object.keys(keys).sort(), def);
  }
});

test('measured sections never take header values: hints live only under headerHints', () => {
  for (const def of ['image', 'science', 'bias', 'dark', 'flat', 'solve']) {
    for (const key of Object.keys(defs[def]!.properties)) {
      assert.ok(!/header|exptime|exposure|filter|imagetyp|dateobs/i.test(key), `${def}.${key}`);
    }
  }
});

test('CSV columns are dotted paths into the row schema', () => {
  assert.equal(new Set(ANALYSIS_CSV_COLUMNS).size, ANALYSIS_CSV_COLUMNS.length);
  const resolve = (def: string, path: string[]): boolean => {
    const props = defs[def]!.properties as Record<string, { $ref?: string; anyOf?: { $ref?: string }[] }>;
    const p = props[path[0]!];
    if (!p) return false;
    if (path.length === 1) return true;
    const target = p.$ref ?? p.anyOf?.find((a) => a.$ref)?.$ref;
    return !!target && resolve(target.replace('#/$defs/', ''), path.slice(1));
  };
  for (const c of ANALYSIS_CSV_COLUMNS) assert.ok(resolve('row', c.split('.')), c);
});

test('the Python copy of the JSON Schema is current', () => {
  const want = JSON.stringify(ANALYSIS_JSON_SCHEMA, null, 2) + '\n';
  if (process.env.UPDATE_ANALYSIS_SCHEMA === '1') writeFileSync(COPY, want);
  const got = readFileSync(COPY, 'utf8');
  assert.equal(got, want, 'stale analysis.schema.json: run UPDATE_ANALYSIS_SCHEMA=1 npm --prefix api test');
  assert.equal(JSON.parse(got)['x-schemaVersion'], ANALYSIS_SCHEMA_VERSION);
});
