// SPDX-License-Identifier: Apache-2.0
import { useState, type ComponentType, type KeyboardEvent } from 'react';
import { useAuth } from '../auth/AuthContext';
import { usePageTitle } from '../usePageTitle';
import AuditTab from './AuditTab';
import PermissionsTab from './PermissionsTab';
import RolesTab from './RolesTab';
import RoutesTab from './RoutesTab';
import UsageTab from './UsageTab';
import UsersTab from './UsersTab';

interface TabDef {
  id: string;
  label: string;
  /** The permission that shows the tab. */
  needs: string;
  Component: ComponentType;
}

/** Add a tab here (e.g. Usage, needs `usage:read`); nothing else changes. */
export const TABS: TabDef[] = [
  { id: 'permissions', label: 'Permissions', needs: 'admin', Component: PermissionsTab },
  { id: 'roles', label: 'Roles', needs: 'admin', Component: RolesTab },
  { id: 'users', label: 'Users', needs: 'admin', Component: UsersTab },
  { id: 'routes', label: 'Routes', needs: 'admin', Component: RoutesTab },
  { id: 'audit', label: 'Audit', needs: 'admin', Component: AuditTab },
  { id: 'usage', label: 'Usage', needs: 'usage:read', Component: UsageTab },
];

export default function AdminPage() {
  usePageTitle('Admin');
  const { has } = useAuth();
  const visible = TABS.filter((t) => has(t.needs));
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
      <h1>Admin</h1>
      {!current ? (
        <p className="muted">There is nothing to manage here with your permissions yet.</p>
      ) : (
        <>
          <div role="tablist" aria-label="Admin sections" className="admin-tabs" onKeyDown={onKeyDown}>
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
          <div id="admin-panel" role="tabpanel" aria-labelledby={`admin-tab-${current.id}`}>
            <current.Component key={current.id} />
          </div>
        </>
      )}
    </div>
  );
}
