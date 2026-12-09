// SPDX-License-Identifier: Apache-2.0
import { useState, type FormEvent } from 'react';
import { ApiError } from '../auth/api';
import { Cluster, Stack, Tip, Toolbar } from '../ui';
import { Code, ErrorNote, GuardedButton, plural, useAdmin, useConfirm, useLoad, type PermissionInfo } from './shared';

/** The uses a refused retire reports, shown under the error. */
function UsesList({ err }: { err: unknown }) {
  const uses =
    err instanceof ApiError
      ? (err.body.uses as { roles?: string[]; users?: string[]; routes?: string[]; everyone?: boolean; excludedBy?: string[] } | undefined)
      : undefined;
  if (!uses) return null;
  return (
    <ul className="admin-uses">
      {uses.roles?.length ? <li>Roles: {uses.roles.join(', ')}</li> : null}
      {uses.users?.length ? <li>{plural(uses.users.length, 'user has it as a direct grant', 'users have it as a direct grant')}</li> : null}
      {uses.routes?.length ? <li>Routes: {uses.routes.join(', ')}</li> : null}
      {uses.everyone ? <li>Granted to everyone signed in (Roles tab)</li> : null}
      {uses.excludedBy?.length ? <li>Excluded by roles: {uses.excludedBy.join(', ')}</li> : null}
    </ul>
  );
}

/** "1 role, 0 users, 2 routes, everyone signed in and 1 exclusion"; empty when unused. */
function usageText(p: PermissionInfo): string {
  const parts = [plural(p.usage.roles, 'role', 'roles'), plural(p.usage.users, 'user', 'users'), plural(p.usage.routes, 'route', 'routes')];
  if (p.usage.everyone) parts.push('the default grant to everyone');
  if (p.usage.exclusions) parts.push(plural(p.usage.exclusions, 'role exclusion', 'role exclusions'));
  const used = p.usage.roles + p.usage.users + p.usage.routes + (p.usage.everyone ? 1 : 0) + (p.usage.exclusions ?? 0) > 0;
  return used ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : '';
}

export default function PermissionsTab() {
  const { get, send } = useAdmin();
  const list = useLoad(() => get<{ permissions: PermissionInfo[] }>('/permissions').then((r) => r.permissions));
  const { ask, dialog } = useConfirm((err) => <UsesList err={err} />);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState('');

  const create = (e: FormEvent) => {
    e.preventDefault();
    ask({
      title: 'Create permission',
      effects: [
        <>
          <Code>{name.trim()}</Code> will be created. It has no effect until it is granted to a role or user, or required by a route.
        </>,
      ],
      confirmLabel: 'Create permission',
      run: async () => {
        await send('POST', '/permissions', { name: name.trim(), description: description.trim() });
        setName('');
        setDescription('');
        list.reload();
      },
    });
  };

  const saveDescription = (p: PermissionInfo) =>
    ask({
      title: `Edit description of ${p.name}`,
      effects: [
        <>
          The description of <Code>{p.name}</Code> will change to “{draft.trim()}”. Nobody's access changes.
        </>,
      ],
      confirmLabel: 'Save description',
      run: async () => {
        await send('PATCH', `/permissions/${encodeURIComponent(p.name)}`, { description: draft.trim() });
        setEditing(null);
        list.reload();
      },
    });

  const retire = (p: PermissionInfo) =>
    ask({
      title: `Retire ${p.name}`,
      effects: [
        <>
          <Code>{p.name}</Code> will be deleted.
        </>,
        usageText(p) ? `It is still used by ${usageText(p)}, so the server will refuse until those are removed.` : 'It is not used by any role, user or route.',
      ],
      confirmLabel: 'Retire permission',
      run: async () => {
        await send('DELETE', `/permissions/${encodeURIComponent(p.name)}`);
        list.reload();
      },
    });

  return (
    <section aria-labelledby="perm-h">
      <Stack gap={5}>
        <h2 id="perm-h">Permissions</h2>
        <form onSubmit={create} aria-label="Create a permission">
          <Toolbar>
            <label className="toolbar-field">
              Name
              <input className="control" value={name} onChange={(e) => setName(e.target.value)} placeholder="observations:submit" maxLength={64} autoComplete="off" />
            </label>
            <label className="toolbar-field">
              Description
              <input className="control" value={description} onChange={(e) => setDescription(e.target.value)} maxLength={500} />
            </label>
            <button className="button" type="submit" disabled={!name.trim() || !description.trim()}>
              Create…
            </button>
            <span className="hint">Lowercase, like <code>resource:action</code>.</span>
          </Toolbar>
        </form>
        <ErrorNote error={list.error} />
        {list.loading && !list.data && <p className="muted">Loading…</p>}
        {list.data && (
          <div className="table-scroll">
            <table className="table">
              <thead>
                <tr>
                  <th>Permission</th>
                  <th>Description</th>
                  <th>Used by <Tip term="permission-used-by" /></th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {list.data.map((p) => (
                  <tr key={p.name}>
                    <td>
                      <Code>{p.name}</Code>
                    </td>
                    <td>
                      {editing === p.name ? (
                        <form
                          onSubmit={(e) => {
                            e.preventDefault();
                            saveDescription(p);
                          }}
                        >
                          <Cluster gap={2}>
                            <label>
                              <span className="visually-hidden">Description of {p.name}</span>
                              <input className="control" value={draft} onChange={(e) => setDraft(e.target.value)} maxLength={500} />
                            </label>
                            <button className="button button-sm" type="submit" disabled={!draft.trim()}>
                              Save…
                            </button>
                            <button className="button button-quiet button-sm" type="button" onClick={() => setEditing(null)}>
                              Cancel
                            </button>
                          </Cluster>
                        </form>
                      ) : (
                        p.description
                      )}
                    </td>
                    <td>
                      {plural(p.usage.roles, 'role', 'roles')}, {plural(p.usage.users, 'user', 'users')}, {plural(p.usage.routes, 'route', 'routes')}
                      {p.usage.everyone ? ', everyone signed in' : ''}
                      {p.usage.exclusions ? `, excluded by ${plural(p.usage.exclusions, 'role', 'roles')}` : ''}
                    </td>
                    <td>
                      <Cluster gap={2}>
                        <GuardedButton
                          reason={p.name === 'authenticated' ? 'It is implicit and has no description to edit.' : null}
                          onClick={() => {
                            setEditing(p.name);
                            setDraft(p.description);
                          }}
                          aria-label={`Edit description of ${p.name}`}
                        >
                          Edit
                        </GuardedButton>
                        <GuardedButton
                          reason={p.reserved ? `“${p.name}” is built in.` : null}
                          onClick={() => retire(p)}
                          aria-label={`Retire ${p.name}`}
                        >
                          Retire
                        </GuardedButton>
                      </Cluster>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Stack>
      {dialog}
    </section>
  );
}
