// SPDX-License-Identifier: Apache-2.0
import { useState, type ComponentType } from 'react';
import { useNavItems } from '../features/NavRenderers';
import { PageHeader, Tabs, tabDomId } from '../ui';
import { usePageTitle } from '../usePageTitle';
import AuditTab from './AuditTab';
import FeaturesTab from './FeaturesTab';
import PermissionsTab from './PermissionsTab';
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
};

export default function AdminPage() {
  usePageTitle('Admin');
  const visible = useNavItems('admin').flatMap((n) => (COMPONENTS[n.to] ? [{ id: n.to, label: n.label, Component: COMPONENTS[n.to] }] : []));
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
            tabs={visible.map((t) => ({ id: t.id, label: t.label }))}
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
