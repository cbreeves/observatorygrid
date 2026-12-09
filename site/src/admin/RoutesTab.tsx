// SPDX-License-Identifier: Apache-2.0
import { useState } from 'react';
import { CheckList, Code, ErrorNote, diff, names, useAdmin, useConfirm, useLoad, type PermissionInfo } from './shared';

interface RouteInfo {
  routeKey: string;
  authorizer: boolean;
  permissions: string[];
  unmapped: boolean;
  adminFloor: boolean;
}
interface Stale {
  routeKey: string;
  permissions: string[];
}

export default function RoutesTab() {
  const { get, send } = useAdmin();
  const data = useLoad(async () => {
    const [routes, permissions] = await Promise.all([
      get<{ routes: RouteInfo[]; stale: Stale[] }>('/routes'),
      get<{ permissions: PermissionInfo[] }>('/permissions'),
    ]);
    return { ...routes, permissions: permissions.permissions };
  });
  const { ask, dialog } = useConfirm();
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState<string[]>([]);

  const put = (routeKey: string, permissions: string[]) => send('PUT', `/routes/${encodeURIComponent(routeKey)}`, { permissions });

  const save = (r: RouteInfo) => {
    const { added, removed } = diff(r.permissions, draft);
    if (!added.length && !removed.length) {
      setEditing(null);
      return;
    }
    ask({
      title: `Change requirements of ${r.routeKey}`,
      effects: [
        draft.length > 0 ? (
          <>
            <Code>{r.routeKey}</Code> will require {names(draft)}; a caller needs all of them.
          </>
        ) : (
          <>
            <Code>{r.routeKey}</Code> will have no requirement and will be denied to everyone.
          </>
        ),
        added.length > 0 && <>Added: {names(added)}.</>,
        removed.length > 0 && <>Removed: {names(removed)}.</>,
      ].filter((x) => x !== false),
      confirmLabel: 'Save requirements',
      run: async () => {
        await put(r.routeKey, draft);
        setEditing(null);
        data.reload();
      },
    });
  };

  const removeStale = (s: Stale) =>
    ask({
      title: `Remove stale requirement ${s.routeKey}`,
      effects: [
        <>
          The requirement <Code>{s.routeKey}</Code> ({names(s.permissions)}) will be removed. That route no longer exists in the API.
        </>,
      ],
      confirmLabel: 'Remove requirement',
      run: async () => {
        await put(s.routeKey, []);
        data.reload();
      },
    });

  const routes = data.data ? [...data.data.routes].sort((a, b) => Number(b.unmapped) - Number(a.unmapped) || a.routeKey.localeCompare(b.routeKey)) : [];

  return (
    <section aria-labelledby="routes-h">
      <h2 id="routes-h">Routes</h2>
      <ErrorNote error={data.error} />
      {data.loading && !data.data && <p className="muted">Loading…</p>}
      {data.data && (
        <>
          {routes.some((r) => r.unmapped) && (
            <p className="error" role="status">
              Routes marked “Unmapped” have no requirement and are denied to everyone until you map them.
            </p>
          )}
          <ul className="admin-cards">
            {routes.map((r) => (
              <li key={r.routeKey} className={`panel${r.unmapped ? ' admin-unmapped' : ''}`}>
                <h3>
                  <Code>{r.routeKey}</Code> {r.unmapped && <strong className="admin-flag">Unmapped</strong>}
                </h3>
                {editing === r.routeKey ? (
                  <form
                    className="form"
                    onSubmit={(e) => {
                      e.preventDefault();
                      save(r);
                    }}
                  >
                    <CheckList
                      legend={`Requirements of ${r.routeKey}`}
                      options={data.data!.permissions}
                      selected={draft}
                      onChange={setDraft}
                      locked={r.adminFloor ? { admin: 'admin routes always require it' } : {}}
                    />
                    <div className="actions">
                      <button className="button" type="submit">
                        Review changes…
                      </button>
                      <button className="button button-quiet" type="button" onClick={() => setEditing(null)}>
                        Cancel
                      </button>
                    </div>
                  </form>
                ) : (
                  <>
                    <p>
                      Requires: {r.permissions.length ? names(r.permissions) : <span className="muted">{r.authorizer ? 'nothing mapped' : 'public route (no authorizer)'}</span>}
                    </p>
                    {r.authorizer && (
                      <button
                        className="button button-quiet"
                        type="button"
                        aria-label={`Edit requirements of ${r.routeKey}`}
                        onClick={() => {
                          setEditing(r.routeKey);
                          setDraft(r.adminFloor && !r.permissions.includes('admin') ? ['admin', ...r.permissions] : r.permissions);
                        }}
                      >
                        Edit
                      </button>
                    )}
                  </>
                )}
              </li>
            ))}
          </ul>
          {data.data.stale.length > 0 && (
            <>
              <h3>Stale requirements</h3>
              <p className="muted">These routes no longer exist in the API.</p>
              <ul className="admin-cards">
                {data.data.stale.map((s) => (
                  <li key={s.routeKey} className="panel">
                    <Code>{s.routeKey}</Code> requires {names(s.permissions)}{' '}
                    <button className="button button-quiet" type="button" onClick={() => removeStale(s)} aria-label={`Remove stale requirement ${s.routeKey}`}>
                      Remove
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </>
      )}
      {dialog}
    </section>
  );
}
