// SPDX-License-Identifier: Apache-2.0
// Frame-analysis results (docs/design/frame-analysis.md §3): one row per analyzed frame (or per file or zip entry
// that could not be analyzed, with the reason) and the response's summary. Shared by the analysis package (Python,
// through the JSON Schema below, copied to analysis/frame_analysis/analysis.schema.json), the API and the site.
//
// Decision 1: everything under `image`, `science`, `bias`, `dark` and `flat` is measured from the pixels.
// Header values appear only under `headerHints` (and summary fields whose names say "FromHeader"), never as results.
//
// Versioned: a change to the shape bumps ANALYSIS_SCHEMA_VERSION, and rows record the version they were written with.

export const ANALYSIS_SCHEMA_VERSION = 1;

export const FRAME_TYPES = ['science', 'bias', 'dark', 'flat', 'dark-flat', 'other'] as const;
export type FrameType = (typeof FRAME_TYPES)[number];

/**
 * How the frame type was decided (§3): `category` the observer's category (frames mode); `name` folder or file
 * name (zip mode); `statistics` the measured statistics; `header-hint` IMAGETYP, when names and statistics could not
 * decide; `undetermined` none of them.
 */
export const TYPE_METHODS = ['category', 'name', 'statistics', 'header-hint', 'undetermined'] as const;
export type TypeMethod = (typeof TYPE_METHODS)[number];

export const ROW_STATUSES = ['analyzed', 'failed', 'skipped'] as const;
export type RowStatus = (typeof ROW_STATUSES)[number];

/** Why a file, entry or frame was not analyzed. */
export const ROW_REASON_CODES = [
  'unsupported-format', // a reader for it comes later (T-098) or it is not an image (text)
  'unsupported-layout', // e.g. a data cube or a FITS without an image (T-098 reads planes and extensions)
  'not-fits', 'truncated', 'unreadable', 'empty',
  'too-large', // over the file size or pixel count limits
  'zip-limit', 'unsafe-path', 'executable', 'encrypted', // zip entries (T-070 limits)
  'internal-error',
] as const;
export type RowReasonCode = (typeof ROW_REASON_CODES)[number];

export const SOLVE_REASON_CODES = [
  'no-hints', // no target and no header WCS: we never solve blind (§9)
  'no-scale', // no pixel scale to give the solver a field size
  'no-solution', 'too-few-stars', 'timeout', 'solver-missing', 'database-missing', 'solver-error', 'no-output',
] as const;
export type SolveReasonCode = (typeof SOLVE_REASON_CODES)[number];

/** Per-row flags where header hints disagree with the measurements. */
export const ROW_FLAGS = ['image-type-mismatch', 'header-wcs-mismatch'] as const;
export type RowFlag = (typeof ROW_FLAGS)[number];

export const SAMPLE_TYPES = ['uint8', 'int8', 'uint16', 'int16', 'uint32', 'int32', 'uint64', 'int64', 'float32', 'float64'] as const;
export type SampleType = (typeof SAMPLE_TYPES)[number];

export interface Reason<C extends string> {
  code: C;
  /** Plain words for the results table; never contains header values, file contents or coordinates of the site. */
  message: string;
}

/** Every analyzed frame. */
export interface ImageStats {
  width: number;
  height: number;
  /** The stored sample type (after FITS BZERO/BSCALE). */
  sampleType: SampleType;
  /** The saturation level used for the saturated and clipped fractions (ADU). */
  saturationAdu: number;
  median: number;
  mean: number;
  std: number;
  min: number;
  max: number;
}

export interface SolveResult {
  status: 'solved' | 'not-solved';
  reason: Reason<SolveReasonCode> | null;
  /** Where the center hint came from: the request's target, else a header WCS (hint only). */
  hintSource: 'request-target' | 'header-wcs' | null;
  raDeg: number | null;
  decDeg: number | null;
  rotationDeg: number | null;
  scaleArcsecPerPx: number | null;
  fovWidthDeg: number | null;
  fovHeightDeg: number | null;
  /** The request's target lies inside the solved field; null when not solved or there is no target. */
  targetInField: boolean | null;
}

export interface ScienceStats {
  starCount: number;
  fwhmPx: number | null;
  /** From the plate solution's scale, else the train's; null without either. */
  fwhmArcsec: number | null;
  /** Half-flux radius: the radius holding half the star's flux (median over stars). */
  hfrPx: number | null;
  eccentricity: number | null;
  backgroundMedian: number;
  backgroundNoise: number;
  medianSnr: number | null;
  saturatedFraction: number;
  solve: SolveResult;
}

export interface BiasStats {
  /** Sigma-clipped standard deviation of a single bias frame: the read noise, in ADU. */
  readNoiseAdu: number;
}

export interface DarkStats {
  noiseAdu: number;
  hotPixels: number;
  hotPixelFraction: number;
  /** Pixels above this (median + 5σ) are hot. */
  hotThresholdAdu: number;
}

export interface FlatStats {
  medianPercentOfSaturation: number;
  /** Mean of the four corners ÷ the center (vignetting); 1 is flat. */
  cornerToCenter: number;
  /** Share of pixels at the saturation level or at or below zero. */
  clippedFraction: number;
}

/** Header values, shown beside the measurements and used as hints only (decision 1). */
export interface HeaderHints {
  dateObs: string | null;
  exposureSeconds: number | null;
  filter: string | null;
  imageType: string | null;
  /** The header carries a celestial WCS (used only as a solve hint, and compared with our solution). */
  wcs: boolean;
}

export interface AnalysisRow {
  schemaVersion: typeof ANALYSIS_SCHEMA_VERSION;
  /** The response file's id (`ANALYSIS#<responseId>#<fileId>`). */
  fileId: string;
  /** The entry's path inside a zip; null for frames-mode files. */
  entry: string | null;
  /** The HDU or plane within a file (T-098); null for single-image files. */
  part: string | null;
  name: string;
  /** The observer's group (frames mode) or the entry's folder (zip mode). */
  group: string | null;
  status: RowStatus;
  reason: Reason<RowReasonCode> | null;
  frameType: FrameType | null;
  typeMethod: TypeMethod | null;
  /** SHA-256 of the file or zip entry, computed while streaming; null when not read. */
  sha256: string | null;
  image: ImageStats | null;
  science: ScienceStats | null;
  bias: BiasStats | null;
  dark: DarkStats | null;
  flat: FlatStats | null;
  headerHints: HeaderHints | null;
  flags: RowFlag[];
}

export interface SummaryGroup {
  /** The science group's target (its first part), or null. */
  target: string | null;
  /** The filter: the FILTER header hint, else the group's second part. */
  filter: string | null;
  frames: number;
  /** Sum of the frames' EXPTIME header hints: reported as from the header, not measured. */
  integrationSecondsFromHeader: number | null;
  medianFwhmPx: number | null;
  medianFwhmArcsec: number | null;
  medianHfrPx: number | null;
  medianSnr: number | null;
  solvedFraction: number;
}

export interface DarkSignal {
  /** Least-squares fit of the darks' measured median against their EXPTIME header hints. */
  slopeAduPerSecond: number;
  interceptAdu: number;
  frames: number;
}

export interface AnalysisSummary {
  schemaVersion: typeof ANALYSIS_SCHEMA_VERSION;
  rows: number;
  analyzed: number;
  failed: number;
  skipped: number;
  byType: Record<FrameType | 'unknown', number>;
  groups: SummaryGroup[];
  calibration: {
    darkExposuresSecondsFromHeader: number[];
    flatFilters: string[];
    medianReadNoiseAdu: number | null;
    darkSignal: DarkSignal | null;
  };
}

/** analysis.json in the archive. */
export interface AnalysisDocument {
  schemaVersion: typeof ANALYSIS_SCHEMA_VERSION;
  summary: AnalysisSummary;
  rows: AnalysisRow[];
}

// ------------------------------------------------------------ JSON Schema (for Python and for tests)

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };

const num: Json = { type: 'number' };
const nNum: Json = { type: ['number', 'null'] };
const count: Json = { type: 'integer', minimum: 0 };
const fraction: Json = { type: 'number', minimum: 0, maximum: 1 };
const nStr: Json = { type: ['string', 'null'] };
const ref = (name: string) => ({ $ref: `#/$defs/${name}` });
const nullable = (name: string) => ({ anyOf: [ref(name), { type: 'null' }] });
const object = (properties: Record<string, Json>): Json => ({
  type: 'object', additionalProperties: false, required: Object.keys(properties), properties,
});
const reason = (codes: readonly string[]): Json =>
  object({ code: { enum: [...codes] }, message: { type: 'string', maxLength: 500 } });

/** The CSV columns of analysis.csv, in order (dotted paths into a row); shared so the site's export matches. */
export const ANALYSIS_CSV_COLUMNS = [
  'fileId', 'entry', 'part', 'name', 'group', 'status', 'reason.code', 'reason.message', 'frameType', 'typeMethod',
  'sha256',
  'image.width', 'image.height', 'image.sampleType', 'image.saturationAdu', 'image.median', 'image.mean', 'image.std',
  'image.min', 'image.max',
  'science.starCount', 'science.fwhmPx', 'science.fwhmArcsec', 'science.hfrPx', 'science.eccentricity',
  'science.backgroundMedian', 'science.backgroundNoise', 'science.medianSnr', 'science.saturatedFraction',
  'science.solve.status', 'science.solve.reason.code', 'science.solve.reason.message', 'science.solve.hintSource',
  'science.solve.raDeg', 'science.solve.decDeg', 'science.solve.rotationDeg', 'science.solve.scaleArcsecPerPx',
  'science.solve.fovWidthDeg', 'science.solve.fovHeightDeg', 'science.solve.targetInField',
  'bias.readNoiseAdu',
  'dark.noiseAdu', 'dark.hotPixels', 'dark.hotPixelFraction', 'dark.hotThresholdAdu',
  'flat.medianPercentOfSaturation', 'flat.cornerToCenter', 'flat.clippedFraction',
  'headerHints.dateObs', 'headerHints.exposureSeconds', 'headerHints.filter', 'headerHints.imageType',
  'headerHints.wcs',
  'flags',
] as const;

/** Draft 2020-12; every object closed and every property required (nullable ones say so). */
export const ANALYSIS_JSON_SCHEMA: Json = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://observatorygrid.space/schemas/analysis.json',
  title: 'ObservatoryGrid frame analysis',
  'x-schemaVersion': ANALYSIS_SCHEMA_VERSION,
  'x-csvColumns': [...ANALYSIS_CSV_COLUMNS],
  $ref: '#/$defs/document',
  $defs: {
    rowReason: reason(ROW_REASON_CODES),
    solveReason: reason(SOLVE_REASON_CODES),
    image: object({
      width: count, height: count, sampleType: { enum: [...SAMPLE_TYPES] }, saturationAdu: num,
      median: num, mean: num, std: num, min: num, max: num,
    }),
    solve: object({
      status: { enum: ['solved', 'not-solved'] },
      reason: nullable('solveReason'),
      hintSource: { enum: ['request-target', 'header-wcs', null] },
      raDeg: nNum, decDeg: nNum, rotationDeg: nNum, scaleArcsecPerPx: nNum, fovWidthDeg: nNum, fovHeightDeg: nNum,
      targetInField: { type: ['boolean', 'null'] },
    }),
    science: object({
      starCount: count, fwhmPx: nNum, fwhmArcsec: nNum, hfrPx: nNum, eccentricity: nNum,
      backgroundMedian: num, backgroundNoise: num, medianSnr: nNum, saturatedFraction: fraction, solve: ref('solve'),
    }),
    bias: object({ readNoiseAdu: num }),
    dark: object({ noiseAdu: num, hotPixels: count, hotPixelFraction: fraction, hotThresholdAdu: num }),
    flat: object({ medianPercentOfSaturation: num, cornerToCenter: num, clippedFraction: fraction }),
    headerHints: object({
      dateObs: nStr, exposureSeconds: nNum, filter: nStr, imageType: nStr, wcs: { type: 'boolean' },
    }),
    row: object({
      schemaVersion: { const: ANALYSIS_SCHEMA_VERSION },
      fileId: { type: 'string', minLength: 1 },
      entry: nStr, part: nStr,
      name: { type: 'string' },
      group: nStr,
      status: { enum: [...ROW_STATUSES] },
      reason: nullable('rowReason'),
      frameType: { enum: [...FRAME_TYPES, null] },
      typeMethod: { enum: [...TYPE_METHODS, null] },
      sha256: { type: ['string', 'null'], pattern: '^[0-9a-f]{64}$' },
      image: nullable('image'), science: nullable('science'), bias: nullable('bias'), dark: nullable('dark'),
      flat: nullable('flat'), headerHints: nullable('headerHints'),
      flags: { type: 'array', items: { enum: [...ROW_FLAGS] } },
    }),
    group: object({
      target: nStr, filter: nStr, frames: count, integrationSecondsFromHeader: nNum,
      medianFwhmPx: nNum, medianFwhmArcsec: nNum, medianHfrPx: nNum, medianSnr: nNum, solvedFraction: fraction,
    }),
    darkSignal: object({ slopeAduPerSecond: num, interceptAdu: num, frames: count }),
    summary: object({
      schemaVersion: { const: ANALYSIS_SCHEMA_VERSION },
      rows: count, analyzed: count, failed: count, skipped: count,
      byType: object(Object.fromEntries([...FRAME_TYPES, 'unknown'].map((t) => [t, count]))),
      groups: { type: 'array', items: ref('group') },
      calibration: object({
        darkExposuresSecondsFromHeader: { type: 'array', items: num },
        flatFilters: { type: 'array', items: { type: 'string' } },
        medianReadNoiseAdu: nNum,
        darkSignal: nullable('darkSignal'),
      }),
    }),
    document: object({
      schemaVersion: { const: ANALYSIS_SCHEMA_VERSION },
      summary: ref('summary'),
      rows: { type: 'array', items: ref('row') },
    }),
  },
};
