// SPDX-License-Identifier: Apache-2.0
import { useState, type FormEvent } from 'react';
import { ApiError } from '../auth/api';
import { CheckList, Code, ErrorNote, GuardedButton, diff, names, useAdmin, useConfirm, useLoad, type PermissionInfo, type RoleInfo } from './shared';

export default function RolesTab() {
  const { get, send } = useAdmin();
  const data = useLoad(async () => {
    const [roles, permissions] = await Promise.all([get<{ roles: RoleInfo[] }>('/roles'), get<{ permissions: PermissionInfo[] }>('/permissions')]);
    return { roles: roles.roles, permissions: permissions.permissions.filter((p) => p.name !== 'authenticated') };
  });
  const { ask, dialog } = useConfirm();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [editing, setEditing] = useState<RoleInfo | null>(null);
  const [draftDescription, setDraftDescription] = useState('');
  const [draftPermissions, setDraftPermissions] = useState<string[]>([]);
  // Roles the server refused to delete because they have members; learned from its answer.
  const [withMembers, setWithMembers] = useState<string[]>([]);

  const create = (e: FormEvent) => {
    e.preventDefault();
    ask({
      title: 'Create role',
      effects: [
        <>
          The role <Code>{name.trim()}</Code> will be created with no permissions and no members.
        </>,
      ],
      confirmLabel: 'Create role',
      run: async () => {
        await send('POST', '/roles', { name: name.trim(), description: description.trim() });
        setName('');
        setDescription('');
        data.reload();
      },
    });
  };

  const startEdit = (r: RoleInfo) => {
    setEditing(r);
    setDraftDescription(r.description);
    setDraftPermissions(r.permissions);
  };

  const save = (r: RoleInfo) => {
    const { added, removed } = diff(r.permissions, draftPermissions);
    const descriptionChanged = draftDescription.trim() !== r.description;
    const effects = [
      added.length > 0 && <>Every member of <Code>{r.name}</Code> will gain {names(added)}.</>,
      removed.length > 0 && <>Every member of <Code>{r.name}</Code> will lose {names(removed)} (unless they hold it another way).</>,
      descriptionChanged && <>The description will change to “{draftDescription.trim()}”.</>,
    ].filter((x) => x !== false);
    if (effects.length === 0) {
      setEditing(null);
      return;
    }
    ask({
      title: `Save changes to ${r.name}`,
      effects,
      confirmLabel: 'Save changes',
      run: async () => {
        const path = `/roles/${encodeURIComponent(r.name)}`;
        if (descriptionChanged) await send('PATCH', path, { description: draftDescription.trim() });
        if (added.length || removed.length) await send('PUT', `${path}/permissions`, { permissions: draftPermissions });
        setEditing(null);
        data.reload();
      },
    });
  };

  const remove = (r: RoleInfo) =>
    ask({
      title: `Delete role ${r.name}`,
      effects: [
        <>
          The role <Code>{r.name}</Code> and its {r.permissions.length} permission grant{r.permissions.length === 1 ? '' : 's'} will be deleted. This cannot be undone.
        </>,
      ],
      confirmLabel: 'Delete role',
      run: async () => {
        try {
          await send('DELETE', `/roles/${encodeURIComponent(r.name)}`);
        } catch (err) {
          if (err instanceof ApiError && err.code === 'has_members') setWithMembers((m) => [...m, r.name]);
          throw err;
        }
        data.reload();
      },
    });

  const deleteReason = (r: RoleInfo) =>
    r.name === 'admin' || r.protected
      ? 'The admin role can never be deleted.'
      : withMembers.includes(r.name)
        ? 'This role still has members. Remove them from it first.'
        : null;

  return (
    <section aria-labelledby="roles-h">
      <h2 id="roles-h">Roles</h2>
      <ErrorNote error={data.error} />
      {data.loading && !data.data && <p className="muted">Loading…</p>}
      {data.data && (
        <ul className="admin-cards">
          {data.data.roles.map((r) => (
            <li key={r.name} className="panel">
              <h3>
                <Code>{r.name}</Code>
              </h3>
              {editing?.name === r.name ? (
                <form
                  className="form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    save(r);
                  }}
                >
                  <label>
                    Description of {r.name}
                    <input value={draftDescription} onChange={(e) => setDraftDescription(e.target.value)} maxLength={500} />
                  </label>
                  <CheckList
                    legend={`Permissions of ${r.name}`}
                    options={data.data!.permissions}
                    selected={draftPermissions}
                    onChange={setDraftPermissions}
                    locked={r.name === 'admin' ? { admin: 'the admin role must keep it' } : {}}
                  />
                  <div className="actions">
                    <button className="button" type="submit" disabled={!draftDescription.trim()}>
                      Review changes…
                    </button>
                    <button className="button button-quiet" type="button" onClick={() => setEditing(null)}>
                      Cancel
                    </button>
                  </div>
                </form>
              ) : (
                <>
                  <p>{r.description || <span className="muted">No description.</span>}</p>
                  <p>
                    Permissions: {r.permissions.length ? names(r.permissions) : <span className="muted">none</span>}
                  </p>
                  <div className="admin-row-actions">
                    <button className="button button-quiet" type="button" onClick={() => startEdit(r)} aria-label={`Edit ${r.name}`}>
                      Edit
                    </button>
                    <GuardedButton reason={deleteReason(r)} onClick={() => remove(r)} aria-label={`Delete ${r.name}`}>
                      Delete
                    </GuardedButton>
                  </div>
                </>
              )}
            </li>
          ))}
        </ul>
      )}

      <form className="form admin-create" onSubmit={create}>
        <h3>Create a role</h3>
        <label>
          Name
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={128} autoComplete="off" />
          <span className="hint">Letters, digits, “.”, “_” or “-”.</span>
        </label>
        <label>
          Description
          <input value={description} onChange={(e) => setDescription(e.target.value)} maxLength={500} />
        </label>
        <div className="actions">
          <button className="button" type="submit" disabled={!name.trim() || !description.trim()}>
            Create…
          </button>
        </div>
      </form>
      {dialog}
    </section>
  );
}
