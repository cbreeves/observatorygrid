// SPDX-License-Identifier: Apache-2.0
import { useState } from 'react';
import { ApiError } from '../auth/api';
import { Cluster, ErrorNote, Field, FieldGroup, Group, Stack } from '../ui';
import { PROGRAMS, validateProfile, type BlackoutRange, type FieldErrors, type Profile } from '../../../shared/equipment';
import { errorText } from './fields';
import type { Call } from './types';

const PROGRAM_LABELS: Record<(typeof PROGRAMS)[number], string> = { exoclock: 'ExoClock', aavso: 'AAVSO', iota: 'IOTA', mpc: 'Minor Planet Center', other: 'Other' };
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export default function ProfileTab({ profile, call, reload }: { profile: Profile; call: Call; reload(): Promise<void> }) {
  const [aavso, setAavso] = useState(profile.aavsoCode ?? '');
  const [programs, setPrograms] = useState<string[]>(profile.programs ?? []);
  const [other, setOther] = useState(profile.programsOther ?? '');
  const [travel, setTravel] = useState(profile.travelKm === undefined ? '' : String(profile.travelKm));
  const [days, setDays] = useState<number[]>(profile.availability?.weekdays ?? []);
  const [blackouts, setBlackouts] = useState<BlackoutRange[]>(profile.availability?.blackouts ?? []);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);

  const toggle = <T,>(list: T[], v: T): T[] => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

  const save = async () => {
    const input: Record<string, unknown> = {};
    if (aavso.trim()) input.aavsoCode = aavso;
    if (programs.length) input.programs = programs;
    if (programs.includes('other') && other.trim()) input.programsOther = other;
    if (travel.trim()) input.travelKm = Number(travel);
    if (days.length || blackouts.length) input.availability = { weekdays: days, blackouts };
    const result = validateProfile(input);
    setSaved(false);
    if (!result.ok) {
      setErrors(result.errors);
      return;
    }
    setErrors({});
    setBusy(true);
    try {
      await call('/equipment/profile', { method: 'PUT', body: { ...result.value, ...(profile.notifications ? { notifications: profile.notifications } : {}) } });
      await reload();
      setSaved(true);
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save your profile.');
    }
    setBusy(false);
  };

  const setRange = (i: number, k: keyof BlackoutRange, v: string) => setBlackouts((b) => b.map((r, j) => (j === i ? { ...r, [k]: v } : r)));

  return (
    <Stack gap={3}>
      <Group title="Observer profile" actions={<button type="button" className="button" disabled={busy} onClick={save}>Save profile</button>}>
        <Field id="profile-aavso" tip="aavso-code" label="AAVSO observer code" hint="Lets us credit your variable-star measurements to you." error={errorText(errors.aavsoCode)}>
          <input type="text" value={aavso} onChange={(e) => setAavso(e.target.value)} />
        </Field>
        <FieldGroup legend="Programs" id="profile-programs" hint="Used to match requests from programs you already take part in." error={errorText(errors.programs)}>
          {PROGRAMS.map((p) => (
            <label key={p} className="checkbox">
              <input type="checkbox" checked={programs.includes(p)} onChange={() => setPrograms(toggle(programs, p))} />
              <span>{PROGRAM_LABELS[p]}</span>
            </label>
          ))}
        </FieldGroup>
        {programs.includes('other') && (
          <Field id="profile-other" label="Other programs" error={errorText(errors.programsOther)}>
            <input type="text" value={other} onChange={(e) => setOther(e.target.value)} />
          </Field>
        )}
        <Field id="profile-travel" tip="travel-distance" label="Travel distance" hint={<>Some occultation requests need you to travel to the path. 0 means only from your sites. <span className="unit">km</span></>} error={errorText(errors.travelKm)}>
          <input type="text" inputMode="decimal" value={travel} onChange={(e) => setTravel(e.target.value)} />
        </Field>
        <FieldGroup legend="Usually observing on" id="profile-days" hint="Used to suggest requests that fit your week." error={errorText(errors['availability.weekdays'])}>
          {WEEKDAYS.map((w, i) => (
            <label key={w} className="checkbox">
              <input type="checkbox" checked={days.includes(i)} onChange={() => setDays(toggle(days, i))} />
              <span>{w}</span>
            </label>
          ))}
        </FieldGroup>
        <FieldGroup legend="Not available" id="profile-blackouts" hint="Date ranges when you can't observe, such as holidays." error={errorText(errors['availability.blackouts'])}>
          {blackouts.map((r, i) => (
            <Cluster key={i} gap={2}>
              <label className="sr-only" htmlFor={`blackout-start-${i}`}>Not available from</label>
              <input id={`blackout-start-${i}`} type="date" value={r.start} onChange={(e) => setRange(i, 'start', e.target.value)} />
              <label className="sr-only" htmlFor={`blackout-end-${i}`}>Not available until</label>
              <input id={`blackout-end-${i}`} type="date" value={r.end} onChange={(e) => setRange(i, 'end', e.target.value)} />
              <button type="button" className="button button-quiet button-sm" onClick={() => setBlackouts(blackouts.filter((_, j) => j !== i))}>Remove</button>
            </Cluster>
          ))}
          <div>
            <button type="button" className="button button-secondary button-sm" onClick={() => setBlackouts([...blackouts, { start: '', end: '' }])}>Add dates</button>
          </div>
        </FieldGroup>
        {error && <ErrorNote>{error}</ErrorNote>}
        {saved && <p className="info" role="status">Profile saved.</p>}
      </Group>
    </Stack>
  );
}
