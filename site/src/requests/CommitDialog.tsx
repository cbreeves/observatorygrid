// SPDX-License-Identifier: Apache-2.0
// Commit (or change) a commitment: shows exactly what the researcher will see (docs/design/science-requests.md §2
// decision 3, §6), the credit policy, and that committing licenses no data.
import { useState } from 'react';
import { useAuth } from '../auth/AuthContext';
import { ApiError } from '../auth/api';
import { Dialog, ErrorNote, Field, Stack } from '../ui';
import { Tip } from '../ui/Tip';
import { computeCapabilities, type CapabilitySummary, type Site } from '../../../shared/equipment';
import type { RequirementResult } from '../../../shared/requests';
import type { EquipmentData } from '../equipment/types';
import { windowText } from './format';
import KeyNumbers from './KeyNumbers';
import type { Commitment, DetailResult } from './types';

const CREDIT = { 'co-authorship': 'co-authorship', acknowledgement: 'an acknowledgement', none: 'no credit' } as const;

/** Whole degrees, as stored with the commitment. */
export const roundDeg = (x: number) => Math.round(x) + 0;

/**
 * The capability summary the API stores with the commitment (request-observers.ts checkedPair): the train with the
 * chosen site's sky and seeing, not the train's own site as /equipment shows it (T-132). Undefined if either is
 * missing or the train's items are incomplete.
 */
export function pairSummary(equipment: EquipmentData, trainId: string, siteId: string): CapabilitySummary | undefined {
  const train = equipment.trains.find((t) => t.id === trainId);
  const site = equipment.sites.find((s) => s.id === siteId);
  if (!train || !site?.location) return undefined;
  const { summary: _own, ...plain } = train;
  try {
    return computeCapabilities(plain, equipment.items, site as Site);
  } catch {
    return undefined;
  }
}

export default function CommitDialog({ detail, equipment, existing, onClose, onDone }: {
  detail: DetailResult; equipment: EquipmentData; existing: Commitment | null; onClose(): void; onDone(c: Commitment): void;
}) {
  const { call } = useAuth();
  const { request } = detail;
  const matching = detail.pairs.filter((p) => p.outcome === 'match');
  const trainIds = [...new Set(matching.map((p) => p.trainId))];
  const [trainId, setTrainId] = useState(existing && trainIds.includes(existing.trainId) ? existing.trainId : (trainIds[0] ?? ''));
  const siteIds = matching.filter((p) => p.trainId === trainId).map((p) => p.siteId);
  const [siteId, setSiteId] = useState(existing && siteIds.includes(existing.siteId) ? existing.siteId : (siteIds[0] ?? ''));
  const windows = request.time.mode === 'windows' && request.time.windows.length > 1 ? request.time.windows : [];
  const [windowIx, setWindowIx] = useState(existing?.window ? windows.findIndex((w) => w.startUtc === existing.window!.startUtc) : -1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reasons, setReasons] = useState<RequirementResult[]>([]);

  const site = equipment.sites.find((s) => s.id === siteId);
  const summary = pairSummary(equipment, trainId, siteId);
  const trainName = (id: string) => equipment.trains.find((t) => t.id === id)?.name ?? id;
  const siteName = (id: string) => equipment.sites.find((s) => s.id === id)?.name ?? id;
  const needsWindow = windows.length > 0 && windowIx < 0;

  const submit = async () => {
    setBusy(true);
    setError(null);
    setReasons([]);
    try {
      const body = { trainId, siteId, ...(windowIx >= 0 ? { window: windows[windowIx] } : {}) };
      const out = await call<{ commitment: Commitment }>(`/requests/${encodeURIComponent(request.id)}/commitments`, { method: existing ? 'PUT' : 'POST', body });
      onDone(out.commitment);
    } catch (err) {
      setBusy(false);
      if (err instanceof ApiError) {
        setError(err.message);
        const r = err.body.reasons;
        if (Array.isArray(r)) setReasons(r as RequirementResult[]);
      } else setError('Could not save your commitment.');
    }
  };

  return (
    <Dialog
      title={existing ? 'Change your commitment' : 'Commit to this request'}
      onClose={onClose}
      dismissible={!busy}
      footer={
        <>
          <button type="button" className="button button-secondary" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="button" className="button" onClick={() => void submit()} disabled={busy || !trainId || !siteId || needsWindow}>
            {busy ? 'Working…' : existing ? 'Save change' : 'Commit'}
          </button>
        </>
      }
    >
      <Stack gap={3}>
        <Field id="commit-train" label="Imaging train">
          <select id="commit-train" value={trainId} onChange={(e) => {
            setTrainId(e.target.value);
            setSiteId(matching.find((p) => p.trainId === e.target.value)?.siteId ?? '');
          }}>
            {trainIds.map((t) => <option key={t} value={t}>{trainName(t)}</option>)}
          </select>
        </Field>
        <Field id="commit-site" label="Site">
          <select id="commit-site" value={siteId} onChange={(e) => setSiteId(e.target.value)}>
            {siteIds.map((s) => <option key={s} value={s}>{siteName(s)}</option>)}
          </select>
        </Field>
        {windows.length > 0 && (
          <Field id="commit-window" label="Window" hint="This request has several windows. Choose the one you will observe.">
            <select id="commit-window" value={windowIx} onChange={(e) => setWindowIx(Number(e.target.value))}>
              <option value={-1}>Choose…</option>
              {windows.map((w, i) => <option key={w.startUtc} value={i}>{windowText(w)}</option>)}
            </select>
          </Field>
        )}
        <section aria-label="What the researcher will see">
          <h3>What the researcher will see <Tip term="commit-shared" /></h3>
          <ul>
            <li>Your display name: {existing?.displayName ?? 'the name in your profile'}</li>
            <li>The key numbers of this train at this site:</li>
          </ul>
          {summary && <KeyNumbers summary={summary} />}
          <p>
            Your location, rounded to about 1° <Tip term="rounded-location" />:{' '}
            <strong>{site?.location ? `${roundDeg(site.location.latitude)}°, ${roundDeg(site.location.longitude)}°` : 'not available'}</strong>.
            Your exact location and your equipment list are never shared.
          </p>
        </section>
        <p>Credit offered: {CREDIT[request.credit.kind]}{request.credit.detail ? ` (${request.credit.detail})` : ''}.</p>
        <p>Committing licenses no data. Imagery is licensed only when you submit it, under the Observation License.</p>
        {error && <ErrorNote>{error}</ErrorNote>}
        {reasons.length > 0 && (
          <ul aria-label="Why this was refused">
            {reasons.map((r) => <li key={r.key}>{r.reason}</li>)}
          </ul>
        )}
      </Stack>
    </Dialog>
  );
}
