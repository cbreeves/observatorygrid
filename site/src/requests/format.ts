// SPDX-License-Identifier: Apache-2.0
import type { RequestTime, TimeWindow } from '../../../shared/requests';
import type { Fix } from '../../../shared/requests';

export const OUTCOME_LABEL = { match: 'Matches', 'match-if': 'Matches if you add or confirm…', no: 'Not possible' } as const;
export const OUTCOME_ORDER = ['match', 'match-if', 'no'] as const;
export const ICON = { pass: '✔', fail: '✘', unknown: '?' } as const;
export const ICON_WORD = { pass: 'Passes', fail: 'Fails', unknown: 'Unknown' } as const;

/** An instant in the observer's own time zone and in UTC. */
export function both(iso: string): string {
  const d = new Date(iso);
  const local = d.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
  return `${local} (${d.toISOString().slice(0, 16).replace('T', ' ')} UTC)`;
}

export const windowText = (w: TimeWindow) => `${both(w.startUtc)} to ${both(w.endUtc)}`;

/** One line per window, or the campaign or asap period. */
export function timeLines(t: RequestTime): string[] {
  if (t.mode === 'windows') return t.windows.map(windowText);
  if (t.mode === 'campaign') return [`Campaign ${t.startDate} to ${t.endDate}, at least ${t.minNights} night${t.minNights === 1 ? '' : 's'}`];
  return [`As soon as possible: within ${t.withinHours} h of publishing, until ${both(t.untilUtc)}`];
}

/**
 * Where an unknown is completed: the exact item, site, profile field or train in /equipment, and back here after
 * (the equipment page reads these parameters; the return path is always one of ours).
 */
export function fixLink(fix: Fix, returnTo: string): string {
  const p = new URLSearchParams();
  switch (fix.kind) {
    case 'item': p.set('edit', 'item'); p.set('id', fix.itemId); p.set('field', fix.field); break;
    case 'site': p.set('edit', 'site'); p.set('id', fix.siteId); p.set('field', fix.field); break;
    case 'train': p.set('edit', 'train'); p.set('id', fix.trainId); p.set('field', fix.field); break;
    case 'profile': p.set('edit', 'profile'); p.set('field', fix.field); break;
    case 'add': p.set('edit', 'add'); p.set('kind', fix.itemKind); break;
  }
  p.set('return', returnTo);
  return `/equipment?${p.toString()}`;
}

export const fixText = (fix: Fix): string => (fix.kind === 'add' ? 'Add it' : 'Fix this');

/** Accepts only an in-site /requests path, so the equipment page never redirects elsewhere. */
export function safeReturn(value: string | null): string | null {
  return value && /^\/requests(\/[\w-]+)?$/.test(value) ? value : null;
}
