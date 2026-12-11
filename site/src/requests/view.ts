// SPDX-License-Identifier: Apache-2.0
// Words and summaries for the researcher's request screens.
import type { CapabilitySummary } from '../../../shared/equipment';
import type { Darkness, ExternalReport, RequestInput, RequestStatus, ScienceCase, TimeMode } from '../../../shared/requests';
import type { Form } from './form';
import { REQ_INFO } from './form';

/** A request as its owner gets it (GET /api/requests/mine, /api/requests/{id}). */
export interface OwnerRequest extends RequestInput {
  id: string;
  status: RequestStatus;
  version: number;
  createdAt: string;
  updatedAt: string;
  publishedAt?: string;
  changedAt?: string;
  moderation?: { reason: string; at: string };
  /** Observers holding a commitment (counted by the API). */
  commitments: number;
}

/** One commitment as its request's owner sees it (api/src/lib/request-observers.ts sharedView). */
export interface SharedCommitment {
  displayName: string;
  summary: CapabilitySummary;
  location: { lat: number; lon: number };
  window?: { startUtc: string; endUtc: string };
  status: 'committed' | 'withdrawn' | 'needs-recheck';
  committedAt: string;
  updatedAt: string;
  recheckSince?: string;
  responses?: number;
}

export const CASE_BLURB: Record<ScienceCase, string> = {
  'exoplanet-transit': 'Time a planet crossing its star, with baseline either side.',
  'variable-stars': 'Follow a star’s brightness night after night.',
  occultation: 'Record a star vanishing behind an asteroid, from many places at once.',
  astrometry: 'Measure positions of asteroids and comets.',
  transient: 'Catch a new nova, supernova or outburst quickly.',
  spectroscopy: 'Split the light into a spectrum.',
  'high-speed': 'Very short, very fast exposures to freeze the seeing.',
  'deep-imaging': 'Long integrations on faint objects, under dark skies.',
  custom: 'Start empty and choose every requirement yourself.',
};

export const CREDIT_LABELS = { 'co-authorship': 'Co-authorship', acknowledgement: 'Acknowledgement', none: 'No credit' } as const;
export const EXTERNAL_LABELS: Record<ExternalReport, string> = { aavso: 'AAVSO', mpc: 'Minor Planet Center', exoclock: 'ExoClock', url: 'Another website' };
export const MODE_LABELS: Record<TimeMode, string> = { windows: 'Fixed windows', campaign: 'A campaign over a date range', asap: 'As soon as possible' };
export const DARKNESS_LABELS: Record<Darkness, string> = { astronomical: 'Astronomical night', nautical: 'Nautical twilight or darker', any: 'Any' };

const day = (iso: string) => iso.slice(0, 10);

/** The request's time in a few words, for the list. */
export function timeText(r: Pick<RequestInput, 'time'>): string {
  const t = r.time;
  if (t.mode === 'windows') {
    const first = t.windows[0];
    return `${t.windows.length} window${t.windows.length === 1 ? '' : 's'} from ${first ? `${first.startUtc.slice(0, 16).replace('T', ' ')} UTC` : '—'}`;
  }
  if (t.mode === 'campaign') return `${t.startDate} to ${t.endDate}`;
  return `Within ${t.withinHours} h, until ${day(t.untilUtc)}`;
}

export function targetTable(f: Form): { name: string; ra: string; dec: string; mag: string }[] {
  return f.targets.map((t) => ({
    name: t.name.trim(), ra: t.ra.trim(), dec: t.dec.trim(),
    mag: [t.magMin.trim(), t.magMax.trim()].filter(Boolean).join(' to ') + (t.band.trim() && (t.magMin.trim() || t.magMax.trim()) ? ` ${t.band.trim()}` : ''),
  }));
}

export interface SummarySection { title: string; step: number; rows: [string, string][] }

const orDash = (x: string) => x.trim() || '—';

/** What the review step shows: everything the researcher entered, by step. */
export function summaryRows(f: Form): SummarySection[] {
  const t = f.timeMode;
  const time: [string, string][] = [['Mode', MODE_LABELS[t]]];
  if (t === 'windows') f.windows.forEach((w, i) => time.push([`Window ${i + 1}`, `${orDash(w.start)} to ${orDash(w.end)} UTC`]));
  if (t === 'windows' && f.minContinuousMin.trim()) time.push(['Continuous coverage', `${f.minContinuousMin.trim()} min`]);
  if (t === 'campaign') {
    time.push(['Nights', `${orDash(f.startDate)} to ${orDash(f.endDate)}`], ['Cadence', f.cadenceKind === 'interval' ? `every ${orDash(f.everyMin)} min` : 'one series per night'], ['Nights needed', orDash(f.minNights)]);
  }
  if (t === 'asap') time.push(['Start within', `${orDash(f.withinHours)} h`], ['Until', `${orDash(f.untilUtc)} UTC`]);
  time.push(
    ['Minimum altitude', f.minAltitudeDeg.trim() ? `${f.minAltitudeDeg.trim()}°` : f.maxAirmass.trim() ? `airmass ${f.maxAirmass.trim()}` : 'horizon'],
    ['Darkness', DARKNESS_LABELS[f.darkness as Darkness] ?? f.darkness],
  );
  return [
    {
      title: 'Basics', step: 1, rows: [
        ['Science case', f.scienceCase],
        ...(f.scienceCase === 'custom' ? [['Photometry', f.photometry ? 'Yes: a light curve, with comparison stars' : 'No'] as [string, string]] : []),
        ['Title', orDash(f.title)], ['Summary', orDash(f.summary)],
        ['Program', orDash(f.programName)], ['Credit', CREDIT_LABELS[f.creditKind as keyof typeof CREDIT_LABELS] ?? f.creditKind],
        ['External report', f.extKind ? EXTERNAL_LABELS[f.extKind as ExternalReport] : 'None'], ['Report by', orDash(f.reportBy)],
        ['Observers wanted', orDash(f.observersWanted)], ['Priority', f.priority],
      ],
    },
    { title: 'Targets', step: 2, rows: targetTable(f).map((x, i): [string, string] => [`Target ${i + 1}`, `${x.name || '(unnamed)'}, RA ${orDash(x.ra)}, Dec ${orDash(x.dec)}`]) },
    { title: 'Time', step: 3, rows: time },
    {
      title: 'Requirements', step: 4,
      rows: [['Visibility', 'hard (always)'], ...f.requirements.map((q): [string, string] => [REQ_INFO[q.key].label, q.strength])],
    },
  ];
}

/** Key numbers of a committed train, for the commitments table. */
export function trainText(s: CapabilitySummary): string {
  const known = (x: unknown): x is number => typeof x === 'number';
  const bits = [
    `${s.fovArcmin.width.toFixed(0)}′×${s.fovArcmin.height.toFixed(0)}′ field`,
    `${s.imageScaleArcsecPerPx.toFixed(2)}″/px`,
    s.colour === 'mono' ? 'mono' : 'colour',
    s.filters.length ? `filters ${s.filters.join(', ')}` : 'no filters',
    s.timing.class === 'unknown' ? 'timing unknown' : `timing ${s.timing.class}${known(s.timing.accuracyMs) ? ` ±${s.timing.accuracyMs} ms` : ''}`,
  ];
  if (known(s.limitingMagnitude.value)) bits.push(`limiting mag ~${s.limitingMagnitude.value.toFixed(1)}`);
  if (s.spectroscopy !== 'none') bits.push(`spectrograph R ${s.spectroscopy.resolvingPower}`);
  return bits.join(' · ');
}

/** Rounded location (to 1°), for the commitments table. */
export const regionText = (l: { lat: number; lon: number }): string =>
  `${Math.abs(l.lat)}°${l.lat < 0 ? 'S' : 'N'} ${Math.abs(l.lon)}°${l.lon < 0 ? 'W' : 'E'}`;
