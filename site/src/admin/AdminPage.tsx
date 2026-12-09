// SPDX-License-Identifier: Apache-2.0
import { useState, type ComponentType, type KeyboardEvent } from 'react';
import { useNavItems } from '../features/NavRenderers';
import { PageHeader } from '../ui';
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

  const onKeyDown = (e: KeyboardEvent) => {
    const i = visible.findIndex((t) => t.id === current?.id);
    const move = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!move || i < 0) return;
    e.preventDefault();
    const next = visible[(i + move + visible.length) % visible.length];
    choose(next.id);
    document.getElementById(`admin-tab-${next.id}`)?.focus();
  };

  return (
    <div className="admin">
      <PageHeader title="Admin" />
      {!current ? (
        <p className="muted">There is nothing to manage here with your permissions yet.</p>
      ) : (
        <>
          <div role="tablist" aria-label="Admin sections" className="tabs admin-tabs" onKeyDown={onKeyDown}>
            {visible.map((t) => (
              <button
                key={t.id}
                id={`admin-tab-${t.id}`}
                role="tab"
                type="button"
                aria-selected={t.id === current.id}
                aria-controls="admin-panel"
                tabIndex={t.id === current.id ? 0 : -1}
                onClick={() => choose(t.id)}
              >
                {t.label}
              </button>
            ))}
          </div>
          <div id="admin-panel" role="tabpanel" aria-labelledby={`admin-tab-${current.id}`} className="admin-panel">
            <current.Component key={current.id} />
          </div>
        </>
      )}
    </div>
  );
}
