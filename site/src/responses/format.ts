// SPDX-License-Identifier: Apache-2.0
import type { ResponseNight, ResponseStatus } from '../../../shared/responses';
import type { TimeWindow } from '../../../shared/requests';
import { windowText } from '../requests/format';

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
