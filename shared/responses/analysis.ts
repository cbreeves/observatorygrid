// SPDX-License-Identifier: Apache-2.0
// Frame-analysis results (docs/design/frame-analysis.md §3): one row per analyzed frame (or per file or zip entry
// that could not be analyzed, with the reason) and the response's summary. Shared by the analysis package (Python,
// through the JSON Schema below, copied to analysis/frame_analysis/analysis.schema.json), the API and the site.
//
// Decision 1: everything under `image`, `science`, `bias`, `dark` and `flat` is measured from the pixels.
// Header values appear only under `headerHints` (and summary fields whose names say "FromHeader"), never as results.
//
// Versioned: a change to the shape bumps ANALYSIS_SCHEMA_VERSION, and rows record the version they were written with.

export const ANALYSIS_SCHEMA_VERSION = 3;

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
  'unsupported-format', // not an image format we read (e.g. text)
  'unsupported-layout', // e.g. a FITS without an image, or a pixel layout we don't read
  'not-fits', 'truncated', 'unreadable', 'empty',
  'conversion-failed', 'converter-missing', 'timeout', // siril-cli or ffmpeg (XISF, DSLR raw, AVI; T-098)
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

/**
 * Per-row flags. Where header hints disagree with the measurements: `image-type-mismatch`, `header-wcs-mismatch`.
 * Quality (§3.3, T-099; thresholds in analysis/frame_analysis/quality.py): `clouds` (star count and star flux drop
 * against the set while the background does not fall), `trail` (a satellite or aircraft trail), `elongated` (stars
 * elongated: tracking or guiding), `drift` (the field moved from the previous solved frame), `focus` (FWHM well above
 * the set's best), `duplicate` (the same file or the same pixels as an earlier row).
 */
export const QUALITY_FLAGS = ['clouds', 'trail', 'elongated', 'drift', 'focus', 'duplicate'] as const;
export type QualityFlag = (typeof QUALITY_FLAGS)[number];
export const ROW_FLAGS = ['image-type-mismatch', 'header-wcs-mismatch', ...QUALITY_FLAGS] as const;
export type RowFlag = (typeof ROW_FLAGS)[number];

/** Calibration completeness (§3.4): the state of one check of a science group. */
export const CALIBRATION_CHECK_STATES = [
  'matched', // calibration frames fit the lights
  'scalable', // darks: none of the lights' exposure, but darks to scale with a bias
  'not-needed', // flat calibration: the flats are masters
  'mismatched', // frames exist but don't fit (temperature, exposure, size, binning or colour layout)
  'missing', // none
  'unknown', // can't be checked: e.g. the lights' exposure isn't in their headers, or there are no flats yet
] as const;
export type CalibrationCheckState = (typeof CALIBRATION_CHECK_STATES)[number];
export const COMPLETENESS_STATES = ['complete', 'incomplete', 'unknown'] as const;

export const SAMPLE_TYPES = ['uint8', 'int8', 'uint16', 'int16', 'uint32', 'int32', 'uint64', 'int64', 'float32', 'float64'] as const;
export type SampleType = (typeof SAMPLE_TYPES)[number];

/** The file format read (§3), and the program that converted it, if any. */
export const ANALYSIS_FORMATS = ['fits', 'xisf', 'raw', 'ser', 'adv', 'avi'] as const;
export type AnalysisFormat = (typeof ANALYSIS_FORMATS)[number];
export const CONVERTERS = ['siril-cli', 'ffmpeg'] as const;
export type AnalysisConverter = (typeof CONVERTERS)[number];

/**
 * Colour layout (§3.1): `mono`, `cfa` (a Bayer or other colour-filter mosaic) or `rgb` (three planes). `method` is how
 * it was decided: `conversion` (siril-cli's CFA output for DSLR raw), `format` (the SER or ADV header's colour
 * layout, or an RGB AVI), `header-hint` (BAYERPAT, or NAXIS3 = 3 planes), `statistics` (a 2×2 periodic pattern),
 * `none` (nothing says colour: mono). Star measurements use `measuredOn`: the image itself, the 2×2 superpixel
 * (binned) image of a mosaic, or the green plane of an RGB image; star sizes are always in sensor pixels.
 */
export const COLOR_LAYOUTS = ['mono', 'cfa', 'rgb'] as const;
export const COLOR_METHODS = ['conversion', 'format', 'header-hint', 'statistics', 'none'] as const;
export const MEASURED_ON = ['image', 'superpixel', 'green-plane'] as const;

/** Master calibration frames and stacked lights (§3.2), and how they were recognized. */
export const STACK_KINDS = ['master', 'stacked'] as const;
export const STACK_METHODS = ['category', 'header-hint', 'statistics'] as const;

/** Video timing (§3): `present` (every frame has a usable time), `partial` (some), `none`, `invalid` (not in order). */
export const TIMESTAMP_STATES = ['present', 'partial', 'none', 'invalid'] as const;
/** Where video times come from: SER's timestamp trailer, or the UTC time of each ADV frame's STATUS section. */
export const TIME_SOURCES = ['ser-trailer', 'adv-utc', 'none'] as const;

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
  /** Median aperture flux of the brightest unsaturated stars (at most 20), background removed, ADU: the
   * transparency check (faint stars drop out under cloud, so a median over all stars would rise). */
  brightStarFlux: number | null;
  /** Direction of the stars' major axis, degrees counter-clockwise from the image's +x axis (0–180); null when the
   * stars don't agree on one (round stars, or elongation that varies across the field). */
  elongationAngleDeg: number | null;
  /** Linear features found by the Hough transform on the background-subtracted, star-masked image. */
  trails: number;
  saturatedFraction: number;
  solve: SolveResult;
}

export interface BiasStats {
  /** Sigma-clipped standard deviation of a single bias frame: the read noise, in ADU; null for a master (§3.2). */
  readNoiseAdu: number | null;
  /** Sigma-clipped standard deviation of the frame (single or master), ADU. */
  noiseAdu: number;
  /** Fixed pattern: the spread (σ) of the row medians and of the column medians about the frame median, ADU. */
  rowPatternAdu: number;
  columnPatternAdu: number;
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

export interface ColorInfo {
  layout: (typeof COLOR_LAYOUTS)[number];
  /** The 2×2 mosaic pattern, top-left first (e.g. RGGB); null for mono, RGB, or a mosaic of unknown pattern. */
  pattern: string | null;
  method: (typeof COLOR_METHODS)[number];
  measuredOn: (typeof MEASURED_ON)[number];
}

/** Calibration statistics of one colour channel (§3.1): R, G1, G2, B of a mosaic, or R, G, B planes. */
export interface ChannelStats {
  channel: string;
  median: number;
  /** Sigma-clipped standard deviation, ADU. */
  noiseAdu: number;
  /** This channel's median ÷ the mean of the green channels' medians (flat channel balance). */
  relativeToGreen: number | null;
}

export interface StackInfo {
  kind: (typeof STACK_KINDS)[number];
  method: (typeof STACK_METHODS)[number];
  /** NCOMBINE or STACKCNT: from the header, a hint. */
  framesFromHeader: number | null;
}

/** A video file (SER, ADV, AVI): one row; image and type statistics are medians over the sampled frames. */
export interface VideoStats {
  /** Frames found in the file (complete frames, counted by the reader). */
  frames: number;
  /** The frame count the file's header declares (a hint; null when it has none). */
  framesFromHeader: number | null;
  /** Every `sampleEvery`th frame is measured (the first included). */
  sampleEvery: number;
  sampledFrames: number;
  timestamps: (typeof TIMESTAMP_STATES)[number];
  timeSource: (typeof TIME_SOURCES)[number];
  /** From the frame timestamps: 1 ÷ the median interval; null without timestamps. */
  frameRateFromTimestamps: number | null;
  /** The container's nominal rate (AVI): a header value. */
  frameRateFromHeader: number | null;
  /** First to last timestamp, seconds; null without timestamps. */
  durationSeconds: number | null;
  /** ADV: the STATUS section defines status entries (e.g. GPS fix, satellites, system time); null for other formats. */
  statusChannel: boolean | null;
  /** ADV: frames whose SatelliteFixStatus says a GPS time fix (2 or 3); null when the file records no fix status. */
  gpsFixFrames: number | null;
}

/** Header values, shown beside the measurements and used as hints only (decision 1). */
export interface HeaderHints {
  dateObs: string | null;
  exposureSeconds: number | null;
  filter: string | null;
  imageType: string | null;
  /** The header carries a celestial WCS (used only as a solve hint, and compared with our solution). */
  wcs: boolean;
  /** CCD-TEMP (else SET-TEMP), °C: the calibration completeness check (§3.4). */
  sensorTemperatureC: number | null;
  /** XBINNING×YBINNING, e.g. `2x2`. */
  binning: string | null;
}

/**
 * Set-level quality measures (§3.3), filled once every frame of the response is analyzed (null before, and for rows
 * that weren't analyzed). The set is the single (not stacked, not video) science frames of the same target, filter,
 * exposure and size; values that need a set are null without one.
 */
export interface QualityStats {
  /** Star count, median star flux and background median ÷ the set's medians. */
  starCountRatio: number | null;
  starFluxRatio: number | null;
  backgroundRatio: number | null;
  /** FWHM ÷ the set's smallest FWHM. */
  fwhmRatioToBest: number | null;
  /** Distance of the solved field center from the previous solved frame of the same target (capture order). */
  driftArcsec: number | null;
  /** The earlier row this one duplicates: its entry or name, and part. */
  duplicateOf: string | null;
}

export interface AnalysisRow {
  schemaVersion: typeof ANALYSIS_SCHEMA_VERSION;
  /** The response file's id (rows are stored as `ANALYSIS#<responseId>#<fileId>#<unit>#<n>`, frame-analysis.md §3). */
  fileId: string;
  /** The entry's path inside a zip; null for frames-mode files. */
  entry: string | null;
  /** The HDU or plane within a file (e.g. `HDU 2`, `plane 3`, `HDU 1 plane 4`); null for single-image files. */
  part: string | null;
  /** The row's 0-based position among the file's images (HDUs and planes in file order); null for single-image files. */
  index: number | null;
  /** The format read, and the converter it went through (§3). Null when the file was not read. */
  format: AnalysisFormat | null;
  conversion: AnalysisConverter | null;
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
  color: ColorInfo | null;
  /** Per-channel statistics of colour calibration frames (bias, dark, flat, dark-flat); null otherwise. */
  channels: ChannelStats[] | null;
  stack: StackInfo | null;
  video: VideoStats | null;
  quality: QualityStats | null;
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

export interface CalibrationCheck {
  status: CalibrationCheckState;
  /** Calibration frames that fit, and how many of them are masters. */
  frames: number;
  masters: number;
  /** Plain words: why it doesn't fit, or a note on what couldn't be compared; null when nothing to say. */
  message: string | null;
}

/**
 * Calibration completeness of one science group (§3.4): the single science frames of the same target, filter,
 * binning, size, colour layout, exposure (±1 %) and sensor temperature (±2 °C). Exposure, temperature and binning
 * come from the headers, and are named so; the size and layout are measured.
 */
export interface CompletenessGroup {
  target: string | null;
  filter: string | null;
  binningFromHeader: string | null;
  exposureSecondsFromHeader: number | null;
  temperatureCFromHeader: number | null;
  width: number;
  height: number;
  layout: (typeof COLOR_LAYOUTS)[number];
  frames: number;
  status: (typeof COMPLETENESS_STATES)[number];
  darks: CalibrationCheck;
  flats: CalibrationCheck;
  /** Dark-flats or a bias for the flats. */
  flatCalibration: CalibrationCheck;
  /** What would fix it, one sentence each; empty when complete. */
  fixes: string[];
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
    /** Median of single bias frames' read noise (masters excluded). */
    medianReadNoiseAdu: number | null;
    darkSignal: DarkSignal | null;
    /** Master calibration frames per type (§3.2). */
    masters: Record<'bias' | 'dark' | 'flat' | 'dark-flat', number>;
    /** Per science group (§3.4). */
    completeness: CompletenessGroup[];
  };
  /** Rows carrying each quality flag (§3.3). */
  flagged: Record<QualityFlag, number>;
  /** Stacked lights (§3.2), and video files (one row each). */
  stacked: number;
  videos: number;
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
  'fileId', 'entry', 'part', 'index', 'name', 'group', 'status', 'reason.code', 'reason.message', 'frameType',
  'typeMethod', 'sha256', 'format', 'conversion',
  'color.layout', 'color.pattern', 'color.method', 'color.measuredOn',
  'stack.kind', 'stack.method', 'stack.framesFromHeader',
  'image.width', 'image.height', 'image.sampleType', 'image.saturationAdu', 'image.median', 'image.mean', 'image.std',
  'image.min', 'image.max',
  'science.starCount', 'science.fwhmPx', 'science.fwhmArcsec', 'science.hfrPx', 'science.eccentricity',
  'science.backgroundMedian', 'science.backgroundNoise', 'science.medianSnr', 'science.brightStarFlux',
  'science.elongationAngleDeg', 'science.trails', 'science.saturatedFraction',
  'science.solve.status', 'science.solve.reason.code', 'science.solve.reason.message', 'science.solve.hintSource',
  'science.solve.raDeg', 'science.solve.decDeg', 'science.solve.rotationDeg', 'science.solve.scaleArcsecPerPx',
  'science.solve.fovWidthDeg', 'science.solve.fovHeightDeg', 'science.solve.targetInField',
  'bias.readNoiseAdu', 'bias.noiseAdu', 'bias.rowPatternAdu', 'bias.columnPatternAdu',
  'dark.noiseAdu', 'dark.hotPixels', 'dark.hotPixelFraction', 'dark.hotThresholdAdu',
  'flat.medianPercentOfSaturation', 'flat.cornerToCenter', 'flat.clippedFraction',
  'headerHints.dateObs', 'headerHints.exposureSeconds', 'headerHints.filter', 'headerHints.imageType',
  'headerHints.wcs', 'headerHints.sensorTemperatureC', 'headerHints.binning',
  'video.frames', 'video.framesFromHeader', 'video.sampleEvery', 'video.sampledFrames', 'video.timestamps',
  'video.timeSource', 'video.frameRateFromTimestamps', 'video.frameRateFromHeader', 'video.durationSeconds',
  'video.statusChannel', 'video.gpsFixFrames',
  'channels',
  'quality.starCountRatio', 'quality.starFluxRatio', 'quality.backgroundRatio', 'quality.fwhmRatioToBest',
  'quality.driftArcsec', 'quality.duplicateOf',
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
      backgroundMedian: num, backgroundNoise: num, medianSnr: nNum, brightStarFlux: nNum,
      elongationAngleDeg: { type: ['number', 'null'], minimum: 0, maximum: 180 }, trails: count,
      saturatedFraction: fraction, solve: ref('solve'),
    }),
    bias: object({ readNoiseAdu: nNum, noiseAdu: num, rowPatternAdu: num, columnPatternAdu: num }),
    dark: object({ noiseAdu: num, hotPixels: count, hotPixelFraction: fraction, hotThresholdAdu: num }),
    flat: object({ medianPercentOfSaturation: num, cornerToCenter: num, clippedFraction: fraction }),
    color: object({
      layout: { enum: [...COLOR_LAYOUTS] }, pattern: { type: ['string', 'null'], pattern: '^[RGBCMYW]{4}$' },
      method: { enum: [...COLOR_METHODS] }, measuredOn: { enum: [...MEASURED_ON] },
    }),
    channel: object({ channel: { type: 'string', maxLength: 4 }, median: num, noiseAdu: num, relativeToGreen: nNum }),
    stack: object({ kind: { enum: [...STACK_KINDS] }, method: { enum: [...STACK_METHODS] }, framesFromHeader: nNum }),
    video: object({
      frames: count, framesFromHeader: { type: ['integer', 'null'], minimum: 0 }, sampleEvery: count,
      sampledFrames: count, timestamps: { enum: [...TIMESTAMP_STATES] }, timeSource: { enum: [...TIME_SOURCES] },
      frameRateFromTimestamps: nNum, frameRateFromHeader: nNum, durationSeconds: nNum,
      statusChannel: { type: ['boolean', 'null'] }, gpsFixFrames: { type: ['integer', 'null'], minimum: 0 },
    }),
    headerHints: object({
      dateObs: nStr, exposureSeconds: nNum, filter: nStr, imageType: nStr, wcs: { type: 'boolean' },
      sensorTemperatureC: nNum, binning: { type: ['string', 'null'], pattern: '^[0-9]{1,2}x[0-9]{1,2}$' },
    }),
    quality: object({
      starCountRatio: nNum, starFluxRatio: nNum, backgroundRatio: nNum, fwhmRatioToBest: nNum,
      driftArcsec: { type: ['number', 'null'], minimum: 0 }, duplicateOf: nStr,
    }),
    calibrationCheck: object({
      status: { enum: [...CALIBRATION_CHECK_STATES] }, frames: count, masters: count,
      message: { type: ['string', 'null'], maxLength: 500 },
    }),
    completeness: object({
      target: nStr, filter: nStr, binningFromHeader: nStr, exposureSecondsFromHeader: nNum,
      temperatureCFromHeader: nNum, width: count, height: count, layout: { enum: [...COLOR_LAYOUTS] },
      frames: count, status: { enum: [...COMPLETENESS_STATES] },
      darks: ref('calibrationCheck'), flats: ref('calibrationCheck'), flatCalibration: ref('calibrationCheck'),
      fixes: { type: 'array', items: { type: 'string', maxLength: 500 } },
    }),
    row: object({
      schemaVersion: { const: ANALYSIS_SCHEMA_VERSION },
      fileId: { type: 'string', minLength: 1 },
      entry: nStr, part: nStr, index: { type: ['integer', 'null'], minimum: 0 },
      name: { type: 'string' },
      group: nStr,
      status: { enum: [...ROW_STATUSES] },
      reason: nullable('rowReason'),
      frameType: { enum: [...FRAME_TYPES, null] },
      typeMethod: { enum: [...TYPE_METHODS, null] },
      sha256: { type: ['string', 'null'], pattern: '^[0-9a-f]{64}$' },
      format: { enum: [...ANALYSIS_FORMATS, null] }, conversion: { enum: [...CONVERTERS, null] },
      image: nullable('image'), science: nullable('science'), bias: nullable('bias'), dark: nullable('dark'),
      flat: nullable('flat'), headerHints: nullable('headerHints'),
      color: nullable('color'), channels: { anyOf: [{ type: 'array', items: ref('channel') }, { type: 'null' }] },
      stack: nullable('stack'), video: nullable('video'), quality: nullable('quality'),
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
        masters: object(Object.fromEntries(['bias', 'dark', 'flat', 'dark-flat'].map((t) => [t, count]))),
        completeness: { type: 'array', items: ref('completeness') },
      }),
      flagged: object(Object.fromEntries(QUALITY_FLAGS.map((f) => [f, count]))),
      stacked: count, videos: count,
    }),
    document: object({
      schemaVersion: { const: ANALYSIS_SCHEMA_VERSION },
      summary: ref('summary'),
      rows: { type: 'array', items: ref('row') },
    }),
  },
};
