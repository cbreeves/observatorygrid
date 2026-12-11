// SPDX-License-Identifier: Apache-2.0
import { useMemo, useState } from 'react';
import { ApiError } from '../auth/api';
import { Cluster, CheckField, Tip, ErrorNote, Field, Group, Stack, Toolbar } from '../ui';
import {
  UNKNOWN, computeCapabilities, displayName, validateTrain,
  type CapabilitySummary, type FieldErrors, type Item, type ItemKind, type Train,
} from '../../../shared/equipment';
import type { GlossaryKey } from '../help/glossary';
import { KIND_LABELS, errorText, newId } from './fields';
import type { Call, EquipmentData, Nav, SiteView, Target, TrainWithSummary } from './types';

const fmt = (n: number | 'unknown', digits = 1) => (n === UNKNOWN ? 'not entered' : n.toFixed(digits));

export function SamplingBadge({ summary }: { summary: CapabilitySummary }) {
  const s = summary.sampling.state;
  const label = s === UNKNOWN ? 'sampling: unknown' : `sampling: ${s}`;
  return <span className={`badge badge-${s}`}>{label}</span>;
}

/** The values the panel can't show yet, each with where to enter it. */
export function unknownEntries(summary: CapabilitySummary, train: Train, items: readonly Item[], sites: readonly SiteView[]): { text: string; target?: Target }[] {
  const out: { text: string; target?: Target }[] = [];
  const camera = train.cameraId;
  const site = sites.find((s) => s.id === train.siteId);
  if (summary.timing.class === UNKNOWN) out.push({ text: 'timing: not entered', target: { tab: 'inventory', itemId: camera } });
  const speed = summary.speed;
  if ([speed.minExposureS, speed.maxFps, speed.maxFpsRoi, speed.shutter, speed.video].includes(UNKNOWN)) {
    out.push({ text: 'speed: not entered', target: { tab: 'inventory', itemId: camera } });
  }
  if (summary.payload.state === UNKNOWN) {
    const carried = [train.opticsId, train.correctorId, train.cameraId, train.wheelId, train.filterId, ...Object.values(train.wheelSlots ?? {}), train.guiderId, train.guideCameraId, train.focuserId, train.timingId, train.spectrographId];
    const missing = items.find((i) => carried.includes(i.id) && i.weightKg === undefined);
    out.push({ text: 'payload: some weights not entered', target: missing ? { tab: 'inventory', itemId: missing.id } : undefined });
  }
  if (summary.sampling.state === UNKNOWN) {
    out.push({ text: 'sampling: needs a site with seeing', target: site ? { tab: 'sites', siteId: site.id } : undefined });
  }
  const lim = summary.limitingMagnitude;
  if (lim.value === UNKNOWN && 'missing' in lim) {
    const hw = lim.missing.filter((m) => m === 'peakQePct' || m === 'readNoiseE');
    const sky = lim.missing.filter((m) => m === 'skyBrightness' || m === 'seeingArcsec');
    if (hw.length) out.push({ text: 'limiting magnitude: camera QE or read noise not entered', target: { tab: 'inventory', itemId: camera } });
    if (sky.length) out.push({ text: 'limiting magnitude: site sky brightness or seeing not entered', target: site ? { tab: 'sites', siteId: site.id } : undefined });
  }
  for (const [name, v, itemId] of [
    ['go-to', summary.automation.goto, train.mountId], ['non-sidereal tracking', summary.automation.nonSidereal, train.mountId],
    ['portable', summary.automation.portable, train.mountId],
  ] as const) {
    if (v === UNKNOWN) out.push({ text: `${name}: not entered`, target: { tab: 'inventory', itemId } });
  }
  return out;
}

function UnknownList({ entries, nav }: { entries: ReturnType<typeof unknownEntries>; nav: Nav }) {
  if (!entries.length) return null;
  return (
    <div className="notice" aria-label="Values not entered">
      <p>Requests treat values you haven't entered as not satisfied.</p>
      <ul>
        {entries.map((e) => (
          <li key={e.text}>
            {e.text}{' '}
            {e.target && <button type="button" className="link-button" onClick={() => nav.edit(e.target!)}>Enter it</button>}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function CapabilityPanel({ summary, train, items, sites, nav }: {
  summary: CapabilitySummary; train: Train; items: readonly Item[]; sites: readonly SiteView[]; nav: Nav;
}) {
  const lim = summary.limitingMagnitude;
  const t = summary.timing;
  const a = summary.automation;
  const flags = ([['autofocus', a.autofocus], ['rotator', a.rotator], ['guided', a.guided], ['go-to', a.goto], ['non-sidereal', a.nonSidereal], ['unattended', a.unattended], ['portable', a.portable]] as const)
    .filter(([, v]) => v === true).map(([k]) => k);
  const rows: [string, string, TipKey?][] = [
    ['Effective focal length', `${summary.effectiveFocalLengthMm.toFixed(0)} mm`, 'focal-length'],
    ['Focal ratio', `f/${summary.focalRatio.toFixed(1)}`, 'f-ratio'],
    ['Image scale', `${summary.imageScaleArcsecPerPx.toFixed(2)} ″/px`, 'image-scale'],
    ['Sensor size', `${summary.sensorMm.width.toFixed(1)} × ${summary.sensorMm.height.toFixed(1)} mm`],
    ['Field of view', `${summary.fovArcmin.width.toFixed(1)} × ${summary.fovArcmin.height.toFixed(1)} ′`, 'fov'],
    ['Resolving power (Dawes)', `${summary.dawesArcsec.toFixed(2)} ″`, 'resolving-power'],
    ['Sampling', summary.sampling.state === UNKNOWN ? 'unknown: needs a site with seeing' : `${summary.sampling.state} (${summary.sampling.pixelsPerFwhm} px per FWHM)${summary.sampling.note ? `. ${summary.sampling.note}` : ''}`, 'sampling'],
    ['Filters', summary.filters.length ? summary.filters.join(', ') : 'none'],
    ['Colour', summary.colour],
    ['Payload', summary.payload.state === UNKNOWN ? 'unknown: some weights not entered' : `${summary.payload.state}: ${summary.payload.totalKg} of ${summary.payload.mountPayloadKg} kg`, 'payload'],
    ['Automation', flags.length ? flags.join(', ') : 'none'],
    ['Timing', t.class === UNKNOWN ? 'not entered' : `${t.class}${t.accuracyMs === UNKNOWN ? '' : `, ${t.accuracyMs} ms`}`, 'timing-class'],
    ['Speed', `shortest exposure ${fmt(summary.speed.minExposureS, 3)} s, ${fmt(summary.speed.maxFps)} fps (${fmt(summary.speed.maxFpsRoi)} cropped), ${summary.speed.shutter === UNKNOWN ? 'shutter not entered' : `${summary.speed.shutter} shutter`}`],
    ['Spectroscopy', summary.spectroscopy === 'none' ? 'none' : `R ${summary.spectroscopy.resolvingPower}, ${summary.spectroscopy.minNm}–${summary.spectroscopy.maxNm} nm`],
    ['Limiting magnitude (estimate)', lim.value === UNKNOWN ? 'unknown: needs QE, read noise, sky brightness and seeing' : `V ${lim.value} (SNR ${lim.snr} in ${lim.exposureS} s)`, 'limiting-magnitude'],
  ];
  return (
    <Stack gap={3}>
      <dl className="capability" aria-label="Capability summary">
        {rows.map(([k, v, tip]) => (<div key={k}><dt>{k}{tip && <> <Tip term={tip} /></>}</dt><dd>{v}</dd></div>))}
      </dl>
      <UnknownList entries={unknownEntries(summary, train, items, sites)} nav={nav} />
    </Stack>
  );
}

// ------------------------------------------------------------ builder

type Slots = Record<string, string>;
type TipKey = GlossaryKey;
interface SlotDef { key: string; label: string; kind: ItemKind; required?: boolean; tip?: TipKey }
const SLOTS: SlotDef[] = [
  { key: 'mountId', label: 'Mount', kind: 'mount', tip: 'train-mount', required: true },
  { key: 'opticsId', label: 'Optics', kind: 'optics', tip: 'train-optics', required: true },
  { key: 'correctorId', label: 'Corrector', kind: 'corrector', tip: 'train-corrector' },
  { key: 'cameraId', label: 'Camera', kind: 'camera', tip: 'train-camera', required: true },
  { key: 'wheelId', label: 'Filter wheel', kind: 'filter-wheel', tip: 'train-wheel' },
  { key: 'guiderId', label: 'Guider', kind: 'guider', tip: 'train-guider' },
  { key: 'focuserId', label: 'Focuser', kind: 'focuser', tip: 'train-focuser' },
  { key: 'timingId', label: 'Timing device', kind: 'timing-device', tip: 'train-timing' },
  { key: 'spectrographId', label: 'Spectrograph', kind: 'spectrograph', tip: 'train-spectrograph' },
];

function trainToSlots(t?: Train): Slots {
  const s: Slots = {};
  if (!t) return s;
  for (const k of ['mountId', 'opticsId', 'correctorId', 'cameraId', 'wheelId', 'filterId', 'guiderId', 'guideCameraId', 'focuserId', 'timingId', 'spectrographId', 'siteId'] as const) {
    if (t[k]) s[k] = t[k] as string;
  }
  for (const [n, id] of Object.entries(t.wheelSlots ?? {})) s[`slot${n}`] = id;
  return s;
}

/** The train a set of selections describes (as the shared validation takes it). */
export function slotsToTrain(id: string, name: string, unattended: boolean, slots: Slots, items: readonly Item[]): Record<string, unknown> {
  const out: Record<string, unknown> = { id, name };
  for (const k of ['mountId', 'opticsId', 'correctorId', 'cameraId', 'guiderId', 'focuserId', 'timingId', 'spectrographId', 'siteId'] as const) {
    if (slots[k]) out[k] = slots[k];
  }
  if (unattended) out.unattended = true;
  if (slots.guiderId && slots.guideCameraId) out.guideCameraId = slots.guideCameraId;
  if (slots.wheelId) {
    out.wheelId = slots.wheelId;
    const wheel = items.find((i) => i.id === slots.wheelId);
    const n = wheel?.kind === 'filter-wheel' ? wheel.slots : 0;
    const ws: Record<string, string> = {};
    for (let i = 1; i <= n; i++) if (slots[`slot${i}`]) ws[String(i)] = slots[`slot${i}`];
    if (Object.keys(ws).length) out.wheelSlots = ws;
  } else if (slots.filterId) out.filterId = slots.filterId;
  return out;
}

function Builder({ data, call, train, nav, onDone }: { data: EquipmentData; call: Call; train?: TrainWithSummary; nav: Nav; onDone(): void }) {
  const [id] = useState(train?.id ?? newId());
  const [name, setName] = useState(train?.name ?? '');
  const [unattended, setUnattended] = useState(train?.unattended ?? false);
  const [slots, setSlots] = useState<Slots>(trainToSlots(train));
  const [errors, setErrors] = useState<FieldErrors>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: string, v: string) => setSlots((s) => ({ ...s, [k]: v }));
  const ofKind = (k: ItemKind) => data.items.filter((i) => i.kind === k);

  const wheel = data.items.find((i) => i.id === slots.wheelId);
  const wheelSlots = wheel?.kind === 'filter-wheel' ? wheel : undefined;
  const input = slotsToTrain(id, name, unattended, slots, data.items);
  const checked = useMemo(() => validateTrain(input, data.items, data.sites as never), [input, data.items, data.sites]);
  // The panel doesn't wait for a name: it computes from the slots alone.
  const live = useMemo(() => {
    const probe = validateTrain({ ...input, name: name.trim() || 'Untitled' }, data.items, data.sites as never);
    if (!probe.ok) return null;
    const site = data.sites.find((s) => s.id === probe.value.siteId);
    return { train: probe.value, summary: computeCapabilities(probe.value, data.items, site as never) };
  }, [input, name, data.items, data.sites]);

  const save = async () => {
    if (!checked.ok) {
      setErrors(checked.errors);
      return;
    }
    setErrors({});
    setBusy(true);
    try {
      await call(`/equipment/trains/${id}`, { method: train ? 'PUT' : 'POST', body: checked.value });
      onDone();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save the train.');
      setBusy(false);
    }
  };

  const select = (def: { key: string; label: string; required?: boolean; tip?: TipKey }, options: Item[]) => (
    <Field key={def.key} id={`train-${def.key}`} tip={def.tip} label={def.label} error={errorText(errors[def.key])}>
      <select value={slots[def.key] ?? ''} onChange={(e) => set(def.key, e.target.value)}>
        <option value="">{def.required ? 'Choose…' : 'None'}</option>
        {options.map((i) => <option key={i.id} value={i.id}>{displayName(i)}</option>)}
      </select>
    </Field>
  );

  return (
    <div className="builder">
      <Group
        title={train ? 'Edit imaging train' : 'New imaging train'}
        actions={
          <>
            <button type="button" className="button" disabled={busy} onClick={save}>{train ? 'Save changes' : 'Add train'}</button>
            <button type="button" className="button button-secondary" onClick={onDone}>Cancel</button>
          </>
        }
      >
        <Field id="train-name" label="Name" error={errorText(errors.name)}>
          <input type="text" value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        {SLOTS.slice(0, 5).map((s) => select(s, ofKind(s.kind)))}
        {wheelSlots
          ? Array.from({ length: wheelSlots.slots }, (_, i) => i + 1).map((n) =>
              select({ key: `slot${n}`, label: `Wheel slot ${n}`, tip: 'train-wheel-slot' }, ofKind('filter').filter((f) => f.kind === 'filter' && f.size === wheelSlots.size)))
          : select({ key: 'filterId', label: 'Fixed filter', tip: 'train-fixed-filter' }, ofKind('filter'))}
        {errors.wheelSlots && <p className="error">{errorText(errors.wheelSlots)}</p>}
        {SLOTS.slice(5, 6).map((s) => select(s, ofKind(s.kind)))}
        {slots.guiderId && select({ key: 'guideCameraId', label: 'Guide camera', required: true, tip: 'train-guider' }, ofKind('camera'))}
        {SLOTS.slice(6).map((s) => select(s, ofKind(s.kind)))}
        <Field id="train-siteId" tip="train-site" label="Default site" error={errorText(errors.siteId)}>
          <select value={slots.siteId ?? ''} onChange={(e) => set('siteId', e.target.value)}>
            <option value="">None</option>
            {data.sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </Field>
        <CheckField label="Unattended" hint="Can run a night without you present (scheduler, roof control, safety monitor).">
          <input type="checkbox" checked={unattended} onChange={(e) => setUnattended(e.target.checked)} />
        </CheckField>
        {error && <ErrorNote>{error}</ErrorNote>}
      </Group>
      <Group title="Capabilities">
        {live
          ? <CapabilityPanel summary={live.summary} train={live.train} items={data.items} sites={data.sites} nav={nav} />
          : <p className="muted">Choose a mount, optics and camera to see what this train can do.</p>}
      </Group>
    </div>
  );
}

export default function TrainsTab({ data, call, reload, nav }: { data: EquipmentData; call: Call; reload(): Promise<void>; nav: Nav }) {
  const [editing, setEditing] = useState<TrainWithSummary | 'new' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const done = async () => {
    setEditing(null);
    await reload();
  };
  const remove = async (t: TrainWithSummary) => {
    if (!window.confirm(`Delete ${t.name}?`)) return;
    try {
      await call(`/equipment/trains/${t.id}`, { method: 'DELETE' });
      setError(null);
      await reload();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not delete the train.');
    }
  };
  if (editing) return <Builder data={data} call={call} train={editing === 'new' ? undefined : editing} nav={nav} onDone={done} />;
  const addable = data.items.some((i) => i.kind === 'mount') && data.items.some((i) => i.kind === 'optics') && data.items.some((i) => i.kind === 'camera');
  return (
    <Stack gap={4}>
      <Toolbar end={<button type="button" className="button" disabled={data.trains.length >= data.limits.trains} onClick={() => setEditing('new')}>Add train</button>}>
        <span className="muted">{data.trains.length} of {data.limits.trains} trains</span>
      </Toolbar>
      {!addable && <p className="muted">A train needs a mount, optics and a camera. Add them under Inventory ({KIND_LABELS.mount}, {KIND_LABELS.optics}, {KIND_LABELS.camera}).</p>}
      {error && <ErrorNote>{error}</ErrorNote>}
      {data.trains.length > 0 && (
        <table className="table">
          <thead>
            <tr><th scope="col">Name</th><th scope="col" className="num">Focal length</th><th scope="col" className="num">f/</th><th scope="col" className="num">″/px</th><th scope="col">FOV</th><th scope="col">Filters</th><th scope="col">Sampling</th><th scope="col">Not entered</th><th scope="col"><span className="sr-only">Actions</span></th></tr>
          </thead>
          <tbody>
            {data.trains.map((t) => {
              const unknown = unknownEntries(t.summary, t, data.items, data.sites);
              return (
                <tr key={t.id}>
                  <th scope="row">{t.name}</th>
                  <td className="num">{t.summary.effectiveFocalLengthMm.toFixed(0)} mm</td>
                  <td className="num">{t.summary.focalRatio.toFixed(1)}</td>
                  <td className="num">{t.summary.imageScaleArcsecPerPx.toFixed(2)}</td>
                  <td>{t.summary.fovArcmin.width.toFixed(0)} × {t.summary.fovArcmin.height.toFixed(0)} ′</td>
                  <td>{t.summary.filters.join(', ') || 'none'}</td>
                  <td><SamplingBadge summary={t.summary} /></td>
                  <td>
                    {unknown.length > 0 && (
                      <ul className="plain-list">
                        {unknown.map((u) => (
                          <li key={u.text}>
                            {u.text}{' '}
                            {u.target && <button type="button" className="link-button" aria-label={`Enter ${u.text}`} onClick={() => nav.edit(u.target!)}>Enter it</button>}
                          </li>
                        ))}
                      </ul>
                    )}
                  </td>
                  <td>
                    <Cluster gap={1}>
                      <button type="button" className="button button-quiet button-sm" aria-label={`Edit ${t.name}`} onClick={() => setEditing(t)}>Edit</button>
                      <button type="button" className="button button-danger button-sm" aria-label={`Delete ${t.name}`} onClick={() => remove(t)}>Delete</button>
                    </Cluster>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </Stack>
  );
}
