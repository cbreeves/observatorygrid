// SPDX-License-Identifier: Apache-2.0
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { useAuth } from '../auth/AuthContext';
import { useNavItems } from '../features/NavRenderers';
import { Group } from '../ui';
import type { ApplicationResponse } from './types';

/** One short sentence for the profile page. */
export function statusText(r: ApplicationResponse | null): string {
  if (!r) return 'Apply to become a researcher';
  if (r.next.isResearcher) return 'Approved researcher';
  const s = r.current?.status;
  if (s === 'pending') return 'Application pending review';
  if (s === 'rejected') {
    if (r.next.banned) return 'Application not approved';
    return r.next.canEdit ? 'Application not approved: you can edit and resubmit' : 'Application not approved';
  }
  return 'Not applied';
}

/** The profile's "Researcher status" link: a `profile` registry entry, absent while its feature is off for the visitor. */
export default function ResearcherStatusLine() {
  const item = useNavItems('profile').find((n) => n.id === 'profile.researcher');
  if (!item) return null;
  return <StatusPanel to={item.to} />;
}

function StatusPanel({ to }: { to: string }) {
  const { call } = useAuth();
  const [data, setData] = useState<ApplicationResponse | null>(null);
  useEffect(() => {
    let live = true;
    call<ApplicationResponse>('/researcher/application').then((r) => live && setData(r), () => undefined);
    return () => { live = false; };
  }, [call]);
  return (
    <Group title="Researcher status">
      <p>
        {data ? statusText(data) : 'Researcher status'}.{' '}
        <Link to={to}>{data?.next.isResearcher || data?.current ? 'View details' : 'Apply'}</Link>
      </p>
    </Group>
  );
}
