// SPDX-License-Identifier: Apache-2.0
// The frame-analysis results schema (shared/responses/analysis.ts): the JSON Schema matches the TypeScript types,
// and the copy the Python package reads (analysis/frame_analysis/analysis.schema.json) is current.
// After changing analysis.ts: UPDATE_ANALYSIS_SCHEMA=1 npm --prefix api test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  ANALYSIS_CSV_COLUMNS, ANALYSIS_JSON_SCHEMA, ANALYSIS_SCHEMA_VERSION, QUALITY_FLAGS, ROW_FLAGS, type AnalysisDocument,
  type AnalysisRow, type AnalysisSummary,
} from '../responses/index.ts';

const COPY = fileURLToPath(new URL('../../analysis/frame_analysis/analysis.schema.json', import.meta.url));

type Schema = { $defs: Record<string, { required: string[]; properties: Record<string, unknown> }> };
const defs = (ANALYSIS_JSON_SCHEMA as unknown as Schema).$defs;

// Every key of the TypeScript interfaces, checked by the compiler in both directions.
const ROW_KEYS = {
  schemaVersion: 1, fileId: 1, entry: 1, part: 1, index: 1, name: 1, group: 1, status: 1, reason: 1, frameType: 1,
  typeMethod: 1, sha256: 1, format: 1, conversion: 1, image: 1, science: 1, bias: 1, dark: 1, flat: 1, headerHints: 1,
  color: 1, channels: 1, stack: 1, video: 1, quality: 1, flags: 1,
} satisfies Record<keyof AnalysisRow, 1>;
const SUMMARY_KEYS = {
  schemaVersion: 1, rows: 1, analyzed: 1, failed: 1, skipped: 1, byType: 1, groups: 1, calibration: 1, stacked: 1,
  videos: 1, flagged: 1,
} satisfies Record<keyof AnalysisSummary, 1>;
const CALIBRATION_KEYS = {
  darkExposuresSecondsFromHeader: 1, flatFilters: 1, medianReadNoiseAdu: 1, darkSignal: 1, masters: 1,
  completeness: 1,
} satisfies Record<keyof AnalysisSummary['calibration'], 1>;
type Row = AnalysisRow;
const BIAS_KEYS = { readNoiseAdu: 1, noiseAdu: 1, rowPatternAdu: 1, columnPatternAdu: 1 } satisfies Record<keyof NonNullable<Row['bias']>, 1>;
const COLOR_KEYS = { layout: 1, pattern: 1, method: 1, measuredOn: 1 } satisfies Record<keyof NonNullable<Row['color']>, 1>;
const CHANNEL_KEYS = { channel: 1, median: 1, noiseAdu: 1, relativeToGreen: 1 } satisfies Record<keyof NonNullable<Row['channels']>[number], 1>;
const STACK_KEYS = { kind: 1, method: 1, framesFromHeader: 1 } satisfies Record<keyof NonNullable<Row['stack']>, 1>;
const VIDEO_KEYS = {
  frames: 1, framesFromHeader: 1, sampleEvery: 1, sampledFrames: 1, timestamps: 1, timeSource: 1,
  frameRateFromTimestamps: 1, frameRateFromHeader: 1, durationSeconds: 1, statusChannel: 1, gpsFixFrames: 1,
} satisfies Record<keyof NonNullable<Row['video']>, 1>;
const DOCUMENT_KEYS = { schemaVersion: 1, summary: 1, rows: 1 } satisfies Record<keyof AnalysisDocument, 1>;
const SCIENCE_KEYS = {
  starCount: 1, fwhmPx: 1, fwhmArcsec: 1, hfrPx: 1, eccentricity: 1, backgroundMedian: 1, backgroundNoise: 1,
  medianSnr: 1, brightStarFlux: 1, elongationAngleDeg: 1, trails: 1, saturatedFraction: 1, solve: 1,
} satisfies Record<keyof NonNullable<AnalysisRow['science']>, 1>;
const SOLVE_KEYS = {
  status: 1, reason: 1, hintSource: 1, raDeg: 1, decDeg: 1, rotationDeg: 1, scaleArcsecPerPx: 1, fovWidthDeg: 1,
  fovHeightDeg: 1, targetInField: 1,
} satisfies Record<keyof NonNullable<AnalysisRow['science']>['solve'], 1>;
const IMAGE_KEYS = {
  width: 1, height: 1, sampleType: 1, saturationAdu: 1, median: 1, mean: 1, std: 1, min: 1, max: 1,
} satisfies Record<keyof NonNullable<AnalysisRow['image']>, 1>;
const HINT_KEYS = {
  dateObs: 1, exposureSeconds: 1, filter: 1, imageType: 1, wcs: 1, sensorTemperatureC: 1, binning: 1,
} satisfies Record<keyof NonNullable<AnalysisRow['headerHints']>, 1>;

const QUALITY_KEYS = {
  starCountRatio: 1, starFluxRatio: 1, backgroundRatio: 1, fwhmRatioToBest: 1, driftArcsec: 1, duplicateOf: 1,
} satisfies Record<keyof NonNullable<Row['quality']>, 1>;
type Group = AnalysisSummary['calibration']['completeness'][number];
const COMPLETENESS_KEYS = {
  target: 1, filter: 1, binningFromHeader: 1, exposureSecondsFromHeader: 1, temperatureCFromHeader: 1, width: 1,
  height: 1, layout: 1, frames: 1, status: 1, darks: 1, flats: 1, flatCalibration: 1, fixes: 1,
} satisfies Record<keyof Group, 1>;
const CHECK_KEYS = { status: 1, frames: 1, masters: 1, message: 1 } satisfies Record<keyof Group['darks'], 1>;

test('the JSON Schema lists exactly the properties of the TypeScript types, all required', () => {
  for (const [def, keys] of [
    ['row', ROW_KEYS], ['summary', SUMMARY_KEYS], ['document', DOCUMENT_KEYS], ['science', SCIENCE_KEYS],
    ['solve', SOLVE_KEYS], ['image', IMAGE_KEYS], ['headerHints', HINT_KEYS], ['bias', BIAS_KEYS], ['color', COLOR_KEYS],
    ['channel', CHANNEL_KEYS], ['stack', STACK_KEYS], ['video', VIDEO_KEYS], ['quality', QUALITY_KEYS],
    ['completeness', COMPLETENESS_KEYS], ['calibrationCheck', CHECK_KEYS],
  ] as const) {
    const d = defs[def]!;
    assert.deepEqual([...d.required].sort(), Object.keys(keys).sort(), def);
    assert.deepEqual(Object.keys(d.properties).sort(), Object.keys(keys).sort(), def);
  }
});

test('the summary calibration object lists exactly its TypeScript keys', () => {
  const cal = defs.summary!.properties.calibration as { required: string[] };
  assert.deepEqual([...cal.required].sort(), Object.keys(CALIBRATION_KEYS).sort());
});

test('every quality flag is a row flag and is counted in the summary', () => {
  for (const f of QUALITY_FLAGS) assert.ok((ROW_FLAGS as readonly string[]).includes(f), f);
  const flagged = defs.summary!.properties.flagged as { required: string[] };
  assert.deepEqual([...flagged.required].sort(), [...QUALITY_FLAGS].sort());
});

test('measured sections never take header values: hints live only under headerHints', () => {
  for (const def of ['image', 'science', 'bias', 'dark', 'flat', 'solve', 'channel', 'quality']) {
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
