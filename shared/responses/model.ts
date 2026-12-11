// SPDX-License-Identifier: Apache-2.0
// Responses to science requests (docs/design/request-responses.md §3, amended by frame-analysis.md): the response,
// file and comment records; statuses and their transitions; categories and groups; file names; the S3 key; quotas
// and upload sizes. Shared by the API and the site.
import type { FieldErrors, Validation } from '../equipment/types.ts';
import type { HeaderPresence, HeaderProperties } from './header.ts';
import type { ArchiveFlag, EntryFlag } from './zip.ts';
import { RAW_EXTENSIONS } from './magic.ts';

// ------------------------------------------------------------ statuses

export const RESPONSE_STATUSES = [
  'draft', 'licensed', 'submitted', 'analyzing', 'analyzed', 'analysis-failed', 'archived', 'removed', 'files-expired',
] as const;
export type ResponseStatus = (typeof RESPONSE_STATUSES)[number];

/**
 * Allowed status changes. `removed` (moderation) and `files-expired` (retention) are final. An admin may re-run a
 * failed or archived analysis (frame-analysis.md §8), which goes back to `analyzing`.
 */
export const STATUS_TRANSITIONS: Readonly<Record<ResponseStatus, readonly ResponseStatus[]>> = {
  draft: ['licensed', 'removed'],
  licensed: ['submitted', 'removed'],
  submitted: ['analyzing', 'removed', 'files-expired'],
  analyzing: ['analyzed', 'analysis-failed', 'removed', 'files-expired'],
  analyzed: ['archived', 'removed', 'files-expired'],
  'analysis-failed': ['analyzing', 'archived', 'removed', 'files-expired'],
  archived: ['analyzing', 'removed', 'files-expired'],
  removed: [],
  'files-expired': [],
};

export const canTransition = (from: ResponseStatus, to: ResponseStatus): boolean => STATUS_TRANSITIONS[from].includes(to);

/** Before submit: the observer may edit, upload (once licensed) and delete. */
export const isEditable = (s: ResponseStatus): boolean => s === 'draft' || s === 'licensed';
/** Uploads need the license (§3: "required before any upload"). */
export const canUpload = (s: ResponseStatus): boolean => s === 'licensed';
/** Submitted and later: the researcher can see it (§5). */
export const isSubmitted = (s: ResponseStatus): boolean => !isEditable(s);

// ------------------------------------------------------------ categories, groups, names

export const RESPONSE_MODES = ['zip', 'frames'] as const;
export type ResponseMode = (typeof RESPONSE_MODES)[number];

/** Frames-mode categories. */
export const CATEGORIES = ['science', 'bias', 'dark', 'flat', 'dark-flat', 'other'] as const;
export type Category = (typeof CATEGORIES)[number];
/** Calibration categories, whose groups may be marked master (frame-analysis.md §3.2). */
export const CALIBRATION_CATEGORIES: readonly Category[] = ['bias', 'dark', 'flat', 'dark-flat'];
/** Zip mode's one file is stored under this category, as `archive.zip`. */
export const ZIP_CATEGORY = 'archive';
export const ZIP_NAME = 'archive.zip';
export type FileCategory = Category | typeof ZIP_CATEGORY;

/**
 * What a category's group holds (§3). Only `science` requires one, "target" or "target/filter"; for the others it
 * is optional (bias and other have no natural grouping) and an empty group is stored as `_` in the S3 key.
 */
export const GROUP_HINTS: Readonly<Record<Category, string>> = {
  science: 'Target, then filter (e.g. "M 57/R")',
  bias: 'Optional',
  dark: 'Exposure and temperature (e.g. "300s -10C")',
  flat: 'Filter',
  'dark-flat': 'Exposure',
  other: 'Optional',
};

export const MAX_NAME = 200;
export const MAX_GROUP = 80;
export const MAX_NOTE = 4000;
export const MAX_COMMENT = 4000;
export const MAX_LINKS = 10;

/** Allowed extensions (§3), longest first so `.fits.fz` wins over `.fz`. */
export const FILE_EXTENSIONS = [
  '.fits.fz', '.fit.fz', '.fits', '.fit', '.fts', '.xisf', '.ser', '.adv', '.avi', ...RAW_EXTENSIONS,
  '.zip', '.csv', '.txt', '.log',
] as const;
export type FileExtension = (typeof FILE_EXTENSIONS)[number];
export const TEXT_EXTENSIONS: readonly FileExtension[] = ['.csv', '.txt', '.log'];

/** How a file is inspected (§6). */
export type FileFormat = 'fits' | 'xisf' | 'ser' | 'adv' | 'avi' | 'raw' | 'zip' | 'text';

export function formatOf(ext: FileExtension): FileFormat {
  if (ext.startsWith('.fit') || ext === '.fts') return 'fits';
  if (ext === '.xisf' || ext === '.ser' || ext === '.adv' || ext === '.avi' || ext === '.zip') return ext.slice(1) as FileFormat;
  if (TEXT_EXTENSIONS.includes(ext)) return 'text';
  return 'raw';
}

/** The allowed extension `name` ends with (case-insensitive), if any. */
export function extensionOf(name: string): FileExtension | undefined {
  const lower = name.toLowerCase();
  return FILE_EXTENSIONS.find((e) => lower.endsWith(e) && lower.length > e.length);
}

/**
 * Cleans a name or group segment: Unicode NFC; anything but letters, digits, `. _ - +` and spaces becomes `_`;
 * whitespace collapsed and trimmed; leading dots removed (no hidden files, no `.` or `..`).
 */
export function sanitizeSegment(raw: string): string {
  return raw
    .normalize('NFC')
    .replace(/\s+/g, ' ')
    .replace(/[^\p{L}\p{N}._+\- ]/gu, '_')
    .trim()
    .replace(/^[. ]+/, '')
    .trim();
}

/** A file name from the browser: the part after any path, sanitized. */
export const sanitizeName = (raw: string): string => sanitizeSegment(raw.split(/[\\/]/).pop() ?? '');

/**
 * A group: sanitized; for `science`, "target" or "target/filter" (each part sanitized, so the key keeps the
 * one `/`); other categories have no `/`.
 */
export function sanitizeGroup(category: Category, raw: string): string {
  if (category === 'science') {
    const [target = '', ...rest] = raw.split('/');
    const filter = sanitizeSegment(rest.join(' '));
    const t = sanitizeSegment(target);
    return filter ? `${t}/${filter}` : t;
  }
  return sanitizeSegment(raw.replace(/[\\/]/g, ' '));
}

export interface UploadInput {
  category: string;
  group: string;
  name: string;
  bytes: number;
  /** Calibration groups only (frame-analysis.md §3.2). */
  master?: boolean;
}

export interface CleanUpload {
  category: FileCategory;
  group: string;
  name: string;
  extension: FileExtension;
  format: FileFormat;
  bytes: number;
  master: boolean;
}

/**
 * Validates an upload request against the response's mode (§3): category, group, name and extension rules
 * (`.zip` only in zip mode, which takes nothing else and stores it as `archive.zip`; `.csv .txt .log` only in
 * `other`), and a positive size within the per-response quota.
 */
export function validateUpload(mode: ResponseMode, input: UploadInput): Validation<CleanUpload> {
  const errors: FieldErrors = {};
  const name = sanitizeName(typeof input.name === 'string' ? input.name : '');
  const extension = extensionOf(name);
  if (!name) errors.name = 'Give the file a name.';
  else if (name.length > MAX_NAME) errors.name = `File names can be at most ${MAX_NAME} characters.`;
  else if (!extension) errors.name = 'This file type is not accepted.';

  if (!Number.isSafeInteger(input.bytes) || input.bytes <= 0) errors.bytes = 'The file is empty or its size is unknown.';
  else if (input.bytes > RESPONSE_QUOTA_BYTES) errors.bytes = 'The file is larger than a response can hold (200 GB).';

  let category: FileCategory = ZIP_CATEGORY;
  let group = '';
  let master = false;
  if (mode === 'zip') {
    if (extension && extension !== '.zip') errors.name = 'Zip mode takes one .zip file.';
  } else {
    if (!(CATEGORIES as readonly string[]).includes(input.category)) errors.category = 'Choose a category.';
    else {
      category = input.category as Category;
      group = sanitizeGroup(category, typeof input.group === 'string' ? input.group : '');
      if (group.length > MAX_GROUP) errors.group = `Groups can be at most ${MAX_GROUP} characters.`;
      else if (category === 'science' && (group === '' || group.startsWith('/'))) errors.group = 'Name the target.';
      if (extension === '.zip') errors.name = 'Zip files are accepted only in zip mode.';
      else if (extension && TEXT_EXTENSIONS.includes(extension) && category !== 'other') {
        errors.name = 'Text, CSV and log files go under "other".';
      }
      if (input.master === true) {
        if (CALIBRATION_CATEGORIES.includes(category)) master = true;
        else errors.master = 'Only calibration frames can be marked master.';
      }
    }
  }
  if (Object.keys(errors).length > 0 || !extension) return { ok: false, errors };
  return {
    ok: true,
    value: {
      category,
      group,
      name: mode === 'zip' ? ZIP_NAME : name,
      extension,
      format: formatOf(extension),
      bytes: input.bytes,
      master,
    },
  };
}

const ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * `responses/<requestId>/<responseId>/<category>/<group>/<fileId>-<name>` (§3). The ids must be plain ids; the
 * group and name must already be sanitized (an empty group is stored as `_`). Throws on bad ids: they come from
 * our own code, never from the user, so a bad one is a bug.
 */
export function responseKey(requestId: string, responseId: string, category: FileCategory, group: string, fileId: string, name: string): string {
  for (const [label, id] of [['requestId', requestId], ['responseId', responseId], ['fileId', fileId]] as const) {
    if (!ID.test(id)) throw new Error(`responseKey: invalid ${label}`);
  }
  if (name !== sanitizeName(name) || name === '') throw new Error('responseKey: name is not sanitized');
  const g = group === '' ? '_' : group;
  const parts = g.split('/');
  if (parts.length > 2 || parts.some((p) => p === '' || p !== sanitizeSegment(p))) throw new Error('responseKey: group is not sanitized');
  return `${responsePrefix(requestId, responseId)}${category}/${g}/${fileId}-${name}`;
}

/** Every key of a response starts with this (deletes by prefix). */
export function responsePrefix(requestId: string, responseId: string): string {
  if (!ID.test(requestId) || !ID.test(responseId)) throw new Error('responsePrefix: invalid id');
  return `responses/${requestId}/${responseId}/`;
}

/**
 * The objects the archive task writes directly under a response's prefix (frame-analysis.md §4; T-083): the tar of
 * a frames-mode response, and the side files stored beside a zip-mode response's zip (which stays at its own key);
 * the photometry files only when the response had photometry (T-104).
 * Never a file's key (those are `<category>/<group>/…`). Keep in step with ARCHIVE_NAMES in
 * analysis/frame_analysis/archive.py (shared/test/responses-archive.test.ts checks it).
 */
export const ARCHIVE_OBJECT_NAMES = [
  'archive.tar', 'analysis.csv', 'analysis.json', 'photometry.csv', 'photometry.json', 'comparison-stars.csv', 'LICENSE.txt', 'manifest.json',
] as const;

/** The keys of a response's archive objects (deleted by key: retention, removal, erasure). */
export function archiveKeys(requestId: string, responseId: string): string[] {
  const prefix = responsePrefix(requestId, responseId);
  return ARCHIVE_OBJECT_NAMES.map((name) => `${prefix}${name}`);
}

// ------------------------------------------------------------ quotas and upload sizes

const MiB = 1024 * 1024;
const GiB = 1024 * MiB;
/** Per response (decision 6). Binary units: "GB" in the UI means GiB. */
export const RESPONSE_QUOTA_BYTES = 200 * GiB;
/** Stored per observer, across responses (decision 6). */
export const OBSERVER_QUOTA_BYTES = 1024 * GiB;
/**
 * Responses one observer may have to one request (one commitment; §2 decision 8: e.g. one per night). Deleting an
 * unsubmitted response frees its place. Bytes are bounded by the quotas; these bound the number of items (T-124).
 */
export const MAX_RESPONSES_PER_COMMITMENT = 20;
/** Files per response, completed and in progress together (T-124): a long night of short exposures fits. */
export const MAX_FILES_PER_RESPONSE = 10_000;
/** Largest single presigned `PUT` (§4); larger files, and every zip, use multipart. */
export const SINGLE_PUT_MAX_BYTES = 100 * MiB;
export const PART_BYTES = 64 * MiB;
/** S3's limit on parts per upload. */
export const MAX_PARTS = 10_000;
/** Presigned URLs live this long (§4). */
export const PRESIGN_SECONDS = 15 * 60;
/** Part URLs per request (§10). */
export const MAX_PART_URLS_PER_CALL = 100;

export type UploadPlan = { kind: 'put' } | { kind: 'multipart'; partBytes: number; parts: number };

/** A single PUT up to 100 MiB, otherwise (and for every zip) a multipart upload of 64 MiB parts. */
export function uploadPlan(bytes: number, format: FileFormat): UploadPlan {
  if (bytes <= SINGLE_PUT_MAX_BYTES && format !== 'zip') return { kind: 'put' };
  return { kind: 'multipart', partBytes: PART_BYTES, parts: Math.max(1, Math.ceil(bytes / PART_BYTES)) };
}

// ------------------------------------------------------------ records

/** The night a response covers (§3): a UTC date (the night starting that evening), or a request window. */
export type ResponseNight = { kind: 'date'; date: string } | { kind: 'window'; index: number };

export interface LicenseRecord {
  version: string;
  /** ISO instant. */
  acceptedAt: string;
  grantees: { researcherName: string; institution?: string };
}

export interface ResponseLink {
  label: string;
  /** https:// only. */
  url: string;
}

export interface ResponseRecord {
  id: string;
  requestId: string;
  commitmentId?: string;
  observerSub: string;
  /** The display name at creation; pseudonymized on erasure. */
  observerName: string;
  night: ResponseNight;
  /** Snapshots, as on the commitment. */
  trainSummary: string;
  /** Rounded to 1°. */
  siteRegion?: { lat: number; lon: number };
  mode: ResponseMode;
  license?: LicenseRecord;
  note?: string;
  externalLinks?: ResponseLink[];
  status: ResponseStatus;
  /** Set by the researcher. */
  receivedAt?: string;
  /** Totals of completed files. */
  bytes: number;
  fileCount: number;
  /** Set when the request closes: close + 365 days. */
  retainUntil?: string;
  createdAt: string;
  updatedAt: string;
  submittedAt?: string;
}

/** A zip's inspection as stored on the file item: totals and flags, and only the flagged entries (≤ 50). */
export interface ZipSummary {
  entries: number;
  compressedBytes: number;
  uncompressedBytes: number;
  flags: ArchiveFlag[];
  flagged: { name: string; flags: EntryFlag[] }[];
}

/** The result of inspection on arrival (§6), stored on the file item. */
export type Inspection =
  | ({ status: 'ok'; format: 'fits' | 'xisf' | 'ser' | 'adv'; properties: HeaderProperties } & HeaderPresence & {
      /** SER: frames, and whether per-frame timestamps are present. */
      frameCount?: number;
      timestamps?: boolean | null;
      compressed?: boolean;
    })
  | { status: 'ok'; format: 'zip'; zip: ZipSummary }
  | { status: 'ok'; format: 'raw' | 'avi' | 'text' }
  | { status: 'error'; format: FileFormat; code: string; message: string };

export interface ResponseFile {
  id: string;
  responseId: string;
  category: FileCategory;
  group: string;
  master?: boolean;
  name: string;
  bytes: number;
  s3Key: string;
  uploadedAt: string;
  /** Absent until inspection has run. */
  inspection?: Inspection;
}

export interface ResponseComment {
  id: string;
  responseId: string;
  authorSub: string;
  authorName: string;
  /** Who wrote it, for display. */
  role: 'observer' | 'researcher';
  /** Plain text, ≤ 4000; shown as text, never as HTML. */
  text: string;
  createdAt: string;
  /** Set when an admin removed it (audited). */
  removedAt?: string;
}

/** Authors may delete their own comment for this long (§7). */
export const COMMENT_DELETE_WINDOW_MS = 15 * 60 * 1000;

/** Trims and checks a note or comment: ≤ 4000 characters, no control characters except newlines and tabs. */
export function cleanText(raw: unknown, max: number, required: boolean): Validation<string> {
  if (raw === undefined || raw === null) return required ? { ok: false, errors: { text: 'Write something.' } } : { ok: true, value: '' };
  if (typeof raw !== 'string') return { ok: false, errors: { text: 'Must be text.' } };
  const text = raw.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim();
  if (required && text === '') return { ok: false, errors: { text: 'Write something.' } };
  if (text.length > max) return { ok: false, errors: { text: `At most ${max} characters.` } };
  return { ok: true, value: text };
}

/** A response's external links: ≤ 10, `https://` only, labels ≤ 80 characters. */
export function validateLinks(raw: unknown): Validation<ResponseLink[]> {
  if (raw === undefined) return { ok: true, value: [] };
  if (!Array.isArray(raw)) return { ok: false, errors: { externalLinks: 'Must be a list.' } };
  if (raw.length > MAX_LINKS) return { ok: false, errors: { externalLinks: `At most ${MAX_LINKS} links.` } };
  const errors: FieldErrors = {};
  const value: ResponseLink[] = [];
  raw.forEach((l: unknown, i) => {
    const link = (l ?? {}) as { label?: unknown; url?: unknown };
    const label = typeof link.label === 'string' ? link.label.trim() : '';
    const url = typeof link.url === 'string' ? link.url.trim() : '';
    let ok = false;
    try { ok = new URL(url).protocol === 'https:' && url.length <= 2000; } catch { ok = false; }
    if (!ok) errors[`externalLinks.${i}.url`] = 'Use an https:// address.';
    if (label.length > 80) errors[`externalLinks.${i}.label`] = 'At most 80 characters.';
    value.push({ label: label || url, url });
  });
  return Object.keys(errors).length ? { ok: false, errors } : { ok: true, value };
}
