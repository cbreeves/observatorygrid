// SPDX-License-Identifier: Apache-2.0
import { useCallback, useEffect, useState, type ComponentType } from 'react';
import { useAuth } from '../auth/AuthContext';
import { useNavItems } from '../features/NavRenderers';
import { PageHeader, Tabs, tabDomId } from '../ui';
import { usePageTitle } from '../usePageTitle';
import AuditTab from './AuditTab';
import FeaturesTab from './FeaturesTab';
import { INBOX_CHANGED } from './inbox';
import InboxTab from './InboxTab';
import PermissionsTab from './PermissionsTab';
import RequestsTab from './RequestsTab';
import ResearchersTab from './ResearchersTab';
import RolesTab from './RolesTab';
import RoutesTab from './RoutesTab';
import UsageTab from './UsageTab';
import UsersTab from './UsersTab';

/** Which component renders each tab; whether a tab is shown comes from the registry (features/nav.ts). */
const COMPONENTS: Record<string, ComponentType> = {
  permissions: PermissionsTab,
  roles: RolesTab,
  users: UsersTab,
  routes: RoutesTab,
  features: FeaturesTab,
  audit: AuditTab,
  usage: UsageTab,
  researchers: ResearchersTab,
  inbox: InboxTab,
  requests: RequestsTab,
};

/** The number of `new` messages, for the Inbox tab's badge; null when the tab isn't shown. Read again when the inbox changes. */
function useInboxCount(shown: boolean): number | null {
  const { call } = useAuth();
  const [count, setCount] = useState<number | null>(null);
  const load = useCallback(() => call<{ new: number }>('/admin/inbox/count').then((r) => setCount(r.new), () => setCount(null)), [call]);
  useEffect(() => {
    if (!shown) return;
    void load();
    window.addEventListener(INBOX_CHANGED, load);
    return () => window.removeEventListener(INBOX_CHANGED, load);
  }, [shown, load]);
  return shown ? count : null;
}

export default function AdminPage() {
  usePageTitle('Admin');
  const visible = useNavItems('admin').flatMap((n) => (COMPONENTS[n.to] ? [{ id: n.to, label: n.label, Component: COMPONENTS[n.to] }] : []));
  const inboxCount = useInboxCount(visible.some((t) => t.id === 'inbox'));
  const [chosen, setChosen] = useState<string | null>(() => new URLSearchParams(window.location.search).get('tab'));
  const current = visible.find((t) => t.id === chosen) ?? visible[0];

  /** The chosen tab is kept in the URL (`?tab=`), so a view can be bookmarked; the tab's own selections are dropped. */
  const choose = (id: string) => {
    setChosen(id);
    window.history.replaceState(window.history.state, '', `${window.location.pathname}?tab=${id}${window.location.hash}`);
  };

  return (
    <div className="admin">
      <PageHeader title="Admin" />
      {!current ? (
        <p className="muted">There is nothing to manage here with your permissions yet.</p>
      ) : (
        <>
          <Tabs
            tabs={visible.map((t) => ({ id: t.id, label: t.label, badge: t.id === 'inbox' ? (inboxCount ?? 0) : 0 }))}
            selected={current.id}
            onSelect={choose}
            label="Admin sections"
            idPrefix="admin-tab"
            panelId="admin-panel"
            className="admin-tabs"
          />
          <div id="admin-panel" role="tabpanel" aria-labelledby={tabDomId('admin-tab', current.id)} className="admin-panel">
            <current.Component key={current.id} />
          </div>
        </>
      )}
    </div>
  );
}
