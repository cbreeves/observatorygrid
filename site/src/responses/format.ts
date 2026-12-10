// SPDX-License-Identifier: Apache-2.0
import type { Inspection, ResponseNight, ResponseStatus } from '../../../shared/responses';
import type { RequestTime, TimeWindow } from '../../../shared/requests';
import { windowText } from '../requests/format';
import type { FileView } from './types';

/** Binary units: "GB" here means GiB, as the quotas do (shared/responses/model.ts). */
export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v >= 100 ? v.toFixed(0) : v.toFixed(1)} ${units[i]}`;
}

export const STATUS_LABEL: Record<ResponseStatus, string> = {
  draft: 'Draft: license not accepted yet',
  licensed: 'Licensed: uploading',
  submitted: 'Submitted',
  analyzing: 'Being analyzed',
  analyzed: 'Analyzed',
  'analysis-failed': 'Submitted (analysis could not finish)',
  archived: 'Submitted (archived)',
  removed: 'Removed by a moderator',
  'files-expired': 'Files deleted after the retention period',
};

export function nightText(night: ResponseNight, windows?: TimeWindow[]): string {
  if (night.kind === 'date') return `the night starting ${night.date} (UTC date)`;
  const w = windows?.[night.index];
  return w ? `the window ${windowText(w)}` : `window ${night.index + 1}`;
}

export const SECTION_LABEL = {
  science: 'Science frames',
  bias: 'Bias',
  dark: 'Darks',
  flat: 'Flats',
  'dark-flat': 'Dark-flats',
  other: 'Other (logs, timing CSV, notes)',
} as const;

// ---- The researcher's screens (T-076; docs/design/request-responses.md §3, §5) ----

export const STATUS_TEXT: Record<ResponseStatus, string> = {
  draft: 'Draft',
  licensed: 'Being prepared',
  submitted: 'Submitted',
  analyzing: 'Being analysed',
  analyzed: 'Analysed',
  'analysis-failed': 'Analysis failed',
  archived: 'Archived',
  removed: 'Removed by an administrator',
  'files-expired': 'Files expired',
};

export const CATEGORY_TEXT: Record<string, string> = {
  science: 'Science frames',
  bias: 'Bias frames',
  dark: 'Dark frames',
  flat: 'Flat frames',
  'dark-flat': 'Dark-flat frames',
  other: 'Other files',
  archive: 'Zip archive',
};
const CATEGORY_ORDER = ['science', 'bias', 'dark', 'flat', 'dark-flat', 'other', 'archive'];

/** Binary units: "GB" here means GiB, as in the quotas. */
export function bytesText(n: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${i === 0 ? v : v.toFixed(v < 10 ? 2 : 1)} ${units[i]}`;
}

export const dayText = (iso: string) => iso.slice(0, 10);
export const instantText = (iso: string) => `${iso.slice(0, 16).replace('T', ' ')} UTC`;

/** The night a response covers, with the request's window when it is one. */
export function nightLabel(n: ResponseNight, time?: RequestTime): string {
  if (n.kind === 'date') return `Night of ${n.date}`;
  const w = time?.mode === 'windows' ? time.windows[n.index] : undefined;
  return w ? `Window ${n.index + 1}: ${instantText(w.startUtc)}` : `Window ${n.index + 1}`;
}

export const regionText = (r?: { lat: number; lon: number }) =>
  r ? `${Math.abs(r.lat)}°${r.lat < 0 ? 'S' : 'N'} ${Math.abs(r.lon)}°${r.lon < 0 ? 'W' : 'E'} (rounded to 1°)` : 'Not shared';

/** A file's inspection in a few words: key numbers for a frame, the totals for a zip, the reason for a failure. */
export function inspectionText(i?: Inspection): string {
  if (!i) return 'Not inspected yet';
  if (i.status === 'error') return `Could not be read: ${i.message}`;
  if (i.format === 'zip') return `${i.zip.entries} entries, ${bytesText(i.zip.uncompressedBytes)} unpacked`;
  if (!('properties' in i)) return 'Accepted';
  const p = i.properties;
  const parts: string[] = [];
  if (p.imageType) parts.push(p.imageType);
  if (p.exposureS !== undefined) parts.push(`${p.exposureS} s`);
  if (p.filter) parts.push(`filter ${p.filter}`);
  if (p.width && p.height) parts.push(`${p.width}×${p.height}`);
  if (p.ccdTempC !== undefined) parts.push(`${p.ccdTempC} °C`);
  if (p.dateObs) parts.push(p.dateObs);
  if (i.frameCount !== undefined) parts.push(`${i.frameCount} frames`);
  return parts.length ? parts.join(', ') : 'Header read';
}

export interface Branch {
  category: string;
  groups: { group: string; files: FileView[]; bytes: number; master: boolean }[];
}

/** Files by category, then group (§3): the tree the response page shows. Categories in the design's order. */
export function fileTree(files: FileView[]): Branch[] {
  const byCat = new Map<string, Map<string, FileView[]>>();
  for (const f of files) {
    const groups = byCat.get(f.category) ?? new Map<string, FileView[]>();
    groups.set(f.group, [...(groups.get(f.group) ?? []), f]);
    byCat.set(f.category, groups);
  }
  return [...byCat.keys()]
    .sort((a, b) => CATEGORY_ORDER.indexOf(a) - CATEGORY_ORDER.indexOf(b))
    .map((category) => ({
      category,
      groups: [...byCat.get(category)!.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([group, list]) => ({ group, files: list, bytes: list.reduce((s, f) => s + f.bytes, 0), master: list.some((f) => f.master) })),
    }));
}
