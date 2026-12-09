// SPDX-License-Identifier: Apache-2.0
import { useState, type FormEvent } from 'react';
import { ApiError } from '../auth/api';
import { Cluster, Field, Group, Stack, Toolbar } from '../ui';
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
        : r.memberCount > 0
          ? `This role has ${r.memberCount} member${r.memberCount === 1 ? '' : 's'}. Remove them from it first.`
          : null;

  return (
    <section aria-labelledby="roles-h">
      <Stack gap={5}>
        <h2 id="roles-h">Roles</h2>
        <form onSubmit={create} aria-label="Create a role">
          <Toolbar>
            <label className="toolbar-field">
              Name
              <input className="control" value={name} onChange={(e) => setName(e.target.value)} maxLength={128} autoComplete="off" />
            </label>
            <label className="toolbar-field">
              Description
              <input className="control" value={description} onChange={(e) => setDescription(e.target.value)} maxLength={500} />
            </label>
            <button className="button" type="submit" disabled={!name.trim() || !description.trim()}>
              Create…
            </button>
            <span className="hint">Letters, digits, “.”, “_” or “-”.</span>
          </Toolbar>
        </form>
        <ErrorNote error={data.error} />
        {data.loading && !data.data && <p className="muted">Loading…</p>}
        {data.data && (
          <Stack as="ul" gap={5} className="admin-cards">
            {data.data.roles.map((r) => (
              <li key={r.name}>
                {editing?.name === r.name ? (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      save(r);
                    }}
                  >
                    <Group
                      title={<Code>{r.name}</Code>}
                      actions={
                        <>
                          <button className="button" type="submit" disabled={!draftDescription.trim()}>
                            Review changes…
                          </button>
                          <button className="button button-secondary" type="button" onClick={() => setEditing(null)}>
                            Cancel
                          </button>
                        </>
                      }
                    >
                      <Field label="Description" id={`role-desc-${r.name}`}>
                        <input value={draftDescription} onChange={(e) => setDraftDescription(e.target.value)} maxLength={500} aria-label={`Description of ${r.name}`} />
                      </Field>
                      <CheckList
                        legend={`Permissions of ${r.name}`}
                        options={data.data!.permissions}
                        selected={draftPermissions}
                        onChange={setDraftPermissions}
                        locked={r.name === 'admin' ? { admin: 'the admin role must keep it' } : {}}
                      />
                    </Group>
                  </form>
                ) : (
                  <Group
                    title={<Code>{r.name}</Code>}
                    actions={
                      <Cluster gap={2}>
                        <button className="button button-secondary" type="button" onClick={() => startEdit(r)} aria-label={`Edit ${r.name}`}>
                          Edit
                        </button>
                        <GuardedButton className="button button-secondary" reason={deleteReason(r)} onClick={() => remove(r)} aria-label={`Delete ${r.name}`}>
                          Delete
                        </GuardedButton>
                      </Cluster>
                    }
                  >
                    <p>{r.description || <span className="muted">No description.</span>}</p>
                    <p>
                      Members: {r.memberCount}
                    </p>
                    <p>
                      Permissions: {r.permissions.length ? names(r.permissions) : <span className="muted">none</span>}
                    </p>
                  </Group>
                )}
              </li>
            ))}
          </Stack>
        )}
      </Stack>
      {dialog}
    </section>
  );
}
