// SPDX-License-Identifier: Apache-2.0
// "About the researcher": the 👁 fields of their approved application, only for a matched observer
// (docs/design/science-requests.md §7; GET /api/requests/{id}/researcher).
import { useEffect, useState } from 'react';
import { useAuth } from '../auth/AuthContext';
import { ApiError } from '../auth/api';
import { Dialog, ErrorNote } from '../ui';
import type { ApplicationForm } from '../../../shared/researcher-application';
import ObserverPreview from '../researcher/ObserverPreview';

type Details = Partial<ApplicationForm> & { displayName: string };

export default function ResearcherDialog({ requestId, onClose }: { requestId: string; onClose(): void }) {
  const { call } = useAuth();
  const [details, setDetails] = useState<Details | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    call<{ researcher: Details }>(`/requests/${encodeURIComponent(requestId)}/researcher`)
      .then((r) => setDetails(r.researcher))
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not load the researcher.'));
  }, [call, requestId]);

  const form: ApplicationForm | null = details && {
    institutionKind: 'other' as ApplicationForm['institutionKind'],
    country: '',
    position: 'other' as ApplicationForm['position'],
    nearTermGoals: '',
    longTermGoals: '',
    ...details,
    links: details.links ?? [],
    researchAreas: details.researchAreas ?? [],
    observationKinds: details.observationKinds ?? [],
  };

  return (
    <Dialog title="About the researcher" onClose={onClose} footer={<button type="button" className="button" onClick={onClose}>Close</button>}>
      {error && <ErrorNote>{error}</ErrorNote>}
      {!details && !error && <p className="muted">Loading…</p>}
      {form && details && <ObserverPreview form={form} name={details.displayName} />}
    </Dialog>
  );
}
