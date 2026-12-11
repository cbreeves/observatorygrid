// SPDX-License-Identifier: Apache-2.0
// What the researcher changed since the observer committed (shared/requests/changes.ts, T-132), in words.
import type { Darkness, RequestChange, RequestTime, RequirementKey } from '../../../shared/requests';
import { timeLines } from './format';
import { REQ_INFO } from './form';
import { DARKNESS_LABELS } from './view';

type Raw = Record<string, unknown>;
const isRaw = (v: unknown): v is Raw => typeof v === 'object' && v !== null && !Array.isArray(v);

const CONSTRAINTS: Record<string, { label: string; text(v: unknown): string }> = {
  minAltitudeDeg: { label: 'Minimum altitude', text: (v) => `${v}°` },
  maxAirmass: { label: 'Maximum airmass', text: (v) => String(v) },
  darkness: { label: 'Darkness', text: (v) => DARKNESS_LABELS[v as Darkness] ?? String(v) },
  moonMinSepDeg: { label: 'Distance from the Moon', text: (v) => `at least ${v}°` },
  moonMaxIllumPct: { label: 'Moon illumination', text: (v) => `at most ${v}%` },
};

const TARGET_PARTS: Record<string, string> = {
  raDeg: 'position', decDeg: 'position', magMin: 'brightness', magMax: 'brightness', band: 'brightness',
  motionArcsecPerMin: 'motion', notes: 'notes', links: 'links',
};

/** A requirement's value and strength, e.g. "At least 200 mm (hard)". */
function requirementText(key: string, v: unknown): string {
  if (!isRaw(v)) return '';
  const info = REQ_INFO[key as RequirementKey];
  const value = v.value;
  const parts: string[] = [];
  if (isRaw(value) && info) {
    if (Array.isArray(value.kinds)) parts.push(`${value.match === 'all-of' ? 'all of' : 'any of'} ${value.kinds.join(', ')}`);
    for (const f of info.fields) {
      if (f.k === 'match' || value[f.k] === undefined) continue;
      parts.push(`${f.label.toLowerCase()} ${String(value[f.k])}${f.unit ? ` ${f.unit}` : ''}`);
    }
  }
  const strength = typeof v.strength === 'string' ? v.strength : '';
  return parts.length ? `${parts.join(', ')} (${strength})` : strength;
}

const regionText = (v: unknown) =>
  isRaw(v) ? `latitude ${v.latMin}° to ${v.latMax}°, longitude ${v.lonMin}° to ${v.lonMax}°` : '';

/** "label: before → after", "label added: after", "label removed (was before)", without values where none were kept. */
function line(label: string, c: RequestChange, text: (v: unknown) => string): string {
  const shown = (k: 'before' | 'after') => k in c && text(c[k]) !== '';
  if (c.change === 'added') return shown('after') ? `${label} added: ${text(c.after)}` : `${label} added`;
  if (c.change === 'removed') return shown('before') ? `${label} removed (was ${text(c.before)})` : `${label} removed`;
  if (shown('before') && shown('after')) return `${label}: ${text(c.before)} → ${text(c.after)}`;
  if (shown('after')) return `${label} changed to ${text(c.after)}`;
  return `${label} changed`;
}

/** One sentence per change, in the order the API keeps (targets, time, constraints, location, requirements). */
export function changeLines(changes: readonly RequestChange[]): string[] {
  return changes.map((c) => {
    switch (c.field) {
      case 'targets': {
        const name = `Target “${c.key ?? ''}”`;
        if (c.change !== 'changed') return `${name} ${c.change}`;
        if (isRaw(c.before) && isRaw(c.after)) {
          const b = c.before;
          const a = c.after;
          const what = [...new Set(Object.keys({ ...b, ...a }).filter((k) => JSON.stringify(b[k]) !== JSON.stringify(a[k])).map((k) => TARGET_PARTS[k] ?? 'details'))];
          if (what.length) return `${name}: ${what.join(', ')} changed`;
        }
        return `${name} changed`;
      }
      case 'time':
        return line('Time', c, (v) => (isRaw(v) && typeof v.mode === 'string' ? timeLines(v as unknown as RequestTime).join('; ') : ''));
      case 'constraints': {
        const known = CONSTRAINTS[c.key ?? ''];
        return line(known?.label ?? String(c.key), c, known?.text ?? String);
      }
      case 'location':
        return c.key === 'region' ? line('Region', c, regionText) : line('Occultation path', c, () => '');
      case 'requirements': {
        const label = REQ_INFO[c.key as RequirementKey]?.label ?? String(c.key);
        return line(`Requirement “${label}”`, c, (v) => requirementText(String(c.key), v));
      }
      default:
        return 'The request changed';
    }
  });
}
