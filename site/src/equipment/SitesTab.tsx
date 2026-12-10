// SPDX-License-Identifier: Apache-2.0
import { useState } from 'react';
import { ApiError } from '../auth/api';
import { CheckField, Cluster, ErrorNote, Field, Group, Stack, Toolbar } from '../ui';
import { validateSite, type FieldErrors } from '../../../shared/equipment';
import { errorText, newId } from './fields';
import type { Call, EquipmentData, SiteView } from './types';

export const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;

const TIME_ZONES: string[] = (() => {
  const intl = Intl as unknown as { supportedValuesOf?: (k: string) => string[] };
  try {
    return intl.supportedValuesOf ? intl.supportedValuesOf('timeZone') : [];
  } catch {
    return [];
  }
})();

interface SiteDraft {
  name: string; latitude: string; longitude: string; permanent: boolean; mpcCode: string; elevationM: string;
  bortle: string; sqm: string; seeingArcsec: string; horizonMinAltDeg: string; perDirection: boolean; horizon: string[]; timeZone: string;
}

const str = (v: number | undefined | null) => (v === undefined || v === null ? '' : String(v));

function toDraft(s?: SiteView): SiteDraft {
  return {
    name: s?.name ?? '', latitude: str(s?.location?.latitude), longitude: str(s?.location?.longitude), permanent: s?.permanent ?? false,
    mpcCode: s?.mpcCode ?? '', elevationM: str(s?.elevationM), bortle: str(s?.bortle), sqm: str(s?.sqm), seeingArcsec: str(s?.seeingArcsec),
    horizonMinAltDeg: str(s?.horizonMinAltDeg), perDirection: !!s?.horizon,
    horizon: s?.horizon ? s.horizon.altitudesDeg.map(String) : COMPASS.map(() => ''), timeZone: s?.timeZone ?? '',
  };
}

/** The draft as the object the shared validation takes (empty values left out). */
export function siteInput(id: string, d: SiteDraft): Record<string, unknown> {
  const n = (v: string) => (v.trim() === '' ? undefined : Number(v));
  const out: Record<string, unknown> = {
    id, name: d.name, timeZone: d.timeZone.trim(),
    location: { latitude: n(d.latitude), longitude: n(d.longitude) },
    permanent: d.permanent,
  };
  const opt: [string, unknown][] = [
    ['mpcCode', d.mpcCode.trim() || undefined], ['elevationM', n(d.elevationM)], ['bortle', n(d.bortle)], ['sqm', n(d.sqm)],
    ['seeingArcsec', n(d.seeingArcsec)], ['horizonMinAltDeg', n(d.horizonMinAltDeg)],
  ];
  for (const [k, v] of opt) if (v !== undefined) out[k] = v;
  if (d.perDirection) out.horizon = { altitudesDeg: d.horizon.map((h) => (h.trim() === '' ? 0 : Number(h))) };
  return out;
}

function SiteForm({ site, call, onDone }: { site?: SiteView; call: Call; onDone(saved: boolean): void }) {
  const [id] = useState(site?.id ?? newId());
  const [d, setD] = useState<SiteDraft>(toDraft(site));
  const [errors, setErrors] = useState<FieldErrors>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = <K extends keyof SiteDraft>(k: K, v: SiteDraft[K]) => setD((x) => ({ ...x, [k]: v }));
  const text = (k: 'name' | 'latitude' | 'longitude' | 'mpcCode' | 'elevationM' | 'bortle' | 'sqm' | 'seeingArcsec' | 'horizonMinAltDeg') => (
    <input type="text" value={d[k]} onChange={(e) => set(k, e.target.value)} />
  );

  const save = async () => {
    const result = validateSite(siteInput(id, d));
    if (!result.ok) {
      setErrors(result.errors);
      return;
    }
    setErrors({});
    setBusy(true);
    try {
      await call(`/equipment/sites/${id}`, { method: site ? 'PUT' : 'POST', body: result.value });
      onDone(true);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save the site.');
      setBusy(false);
    }
  };

  return (
    <Stack gap={3}>
      <Group
        title={site ? 'Edit site' : 'New site'}
        actions={
          <>
            <button type="button" className="button" disabled={busy} onClick={save}>{site ? 'Save changes' : 'Add site'}</button>
            <button type="button" className="button button-secondary" onClick={() => onDone(false)}>Cancel</button>
          </>
        }
      >
        <Field id="site-name" label="Name" error={errorText(errors.name)}>{text('name')}</Field>
        <Field id="site-latitude" tip="site-location" label="Latitude" hint={<span className="unit">° (north positive)</span>} error={errorText(errors['location.latitude'] ?? errors.location)}>{text('latitude')}</Field>
        <Field id="site-longitude" label="Longitude" hint={<span className="unit">° (east positive)</span>} error={errorText(errors['location.longitude'])}>{text('longitude')}</Field>
        <p className="muted location-note">Only you can see this. It's stored encrypted.</p>
        <CheckField label="Permanent observatory" hint="Leave unchecked for a temporary or travel site.">
          <input type="checkbox" checked={d.permanent} onChange={(e) => set('permanent', e.target.checked)} />
        </CheckField>
        <Field id="site-mpc" tip="mpc-code" label="MPC code" hint="Minor Planet Center observatory code (3 characters)." error={errorText(errors.mpcCode)}>{text('mpcCode')}</Field>
        <Field id="site-elevation" label="Elevation" hint={<span className="unit">m</span>} error={errorText(errors.elevationM)}>{text('elevationM')}</Field>
        <Field id="site-bortle" tip="bortle" label="Bortle class" hint="1 (darkest) to 9." error={errorText(errors.bortle)}>{text('bortle')}</Field>
        <Field id="site-sqm" tip="sqm" label="Sky brightness (SQM)" hint={<span className="unit">mag/arcsec²</span>} error={errorText(errors.sqm)}>{text('sqm')}</Field>
        <Field id="site-seeing" tip="seeing" label="Typical seeing" hint={<span className="unit">″ FWHM</span>} error={errorText(errors.seeingArcsec)}>{text('seeingArcsec')}</Field>
        <Field id="site-horizon" tip="horizon" label="Minimum altitude" hint={<span className="unit">° above the horizon</span>} error={errorText(errors.horizonMinAltDeg)}>{text('horizonMinAltDeg')}</Field>
        <CheckField label="Set the horizon per direction" hint="Altitude of the obstructions at each compass point.">
          <input type="checkbox" checked={d.perDirection} onChange={(e) => set('perDirection', e.target.checked)} />
        </CheckField>
        {d.perDirection && COMPASS.map((c, i) => (
          <Field key={c} id={`site-horizon-${c}`} label={`Horizon ${c}`} hint={<span className="unit">°</span>} error={i === 0 ? errorText(errors.horizon) : undefined}>
            <input type="text" value={d.horizon[i] ?? ''} onChange={(e) => set('horizon', d.horizon.map((h, j) => (j === i ? e.target.value : h)))} />
          </Field>
        ))}
        <Field id="site-tz" label="Time zone" hint="Start typing to search, for example Europe/London." error={errorText(errors.timeZone)}>
          <input type="text" list="site-tz-list" value={d.timeZone} onChange={(e) => set('timeZone', e.target.value)} />
        </Field>
        <datalist id="site-tz-list">{TIME_ZONES.map((z) => <option key={z} value={z} />)}</datalist>
        {error && <ErrorNote>{error}</ErrorNote>}
      </Group>
    </Stack>
  );
}

export default function SitesTab({ data, call, reload, editingId, setEditingId }: {
  data: EquipmentData; call: Call; reload(): Promise<void>; editingId: string | null; setEditingId(id: string | null): void;
}) {
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<{ message: string; trains: { id: string; name: string }[] } | null>(null);
  const editing = editingId ? data.sites.find((s) => s.id === editingId) : undefined;
  const done = async (saved: boolean) => {
    setAdding(false);
    setEditingId(null);
    if (saved) await reload();
  };
  const remove = async (s: SiteView) => {
    if (!window.confirm(`Delete ${s.name}?`)) return;
    try {
      await call(`/equipment/sites/${s.id}`, { method: 'DELETE' });
      setError(null);
      await reload();
    } catch (err) {
      setError({ message: err instanceof ApiError ? err.message : 'Could not delete the site.', trains: err instanceof ApiError && Array.isArray(err.body.trains) ? (err.body.trains as { id: string; name: string }[]) : [] });
    }
  };
  if (editing || adding) return <SiteForm key={editing?.id ?? 'new'} site={editing} call={call} onDone={done} />;
  return (
    <Stack gap={4}>
      <Toolbar end={<button type="button" className="button" disabled={data.sites.length >= data.limits.sites} onClick={() => setAdding(true)}>Add site</button>}>
        <span className="muted">{data.sites.length} of {data.limits.sites} sites</span>
      </Toolbar>
      {error && (
        <div className="notice" role="alert">
          {error.message}
          {error.trains.length > 0 && <ul>{error.trains.map((t) => <li key={t.id}>{t.name}</li>)}</ul>}
        </div>
      )}
      {data.sites.length === 0 && <p className="muted">No sites yet.</p>}
      {data.sites.length > 0 && (
        <table className="table">
          <thead><tr><th scope="col">Name</th><th scope="col">Kind</th><th scope="col">Sky</th><th scope="col">Seeing</th><th scope="col">Time zone</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
          <tbody>
            {data.sites.map((s) => (
              <tr key={s.id}>
                <th scope="row">{s.name}</th>
                <td>{s.permanent ? 'permanent' : 'temporary'}</td>
                <td>{s.sqm !== undefined ? `SQM ${s.sqm}` : s.bortle !== undefined ? `Bortle ${s.bortle}` : 'not entered'}</td>
                <td>{s.seeingArcsec !== undefined ? `${s.seeingArcsec}″` : 'not entered'}</td>
                <td>{s.timeZone}</td>
                <td>
                  <Cluster gap={1}>
                    <button type="button" className="button button-quiet button-sm" aria-label={`Edit ${s.name}`} onClick={() => { setError(null); setAdding(false); setEditingId(s.id); }}>Edit</button>
                    <button type="button" className="button button-danger button-sm" aria-label={`Delete ${s.name}`} onClick={() => remove(s)}>Delete</button>
                  </Cluster>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Stack>
  );
}
