// SPDX-License-Identifier: Apache-2.0
import { useState, type FormEvent } from 'react';
import { ApiError } from '../auth/api';
import { Cluster, Field, Group, Stack, Toolbar } from '../ui';
import {
  CheckList,
  Code,
  ErrorNote,
  GuardedButton,
  diff,
  names,
  notDefaultable,
  plural,
  useAdmin,
  useConfirm,
  useLoad,
  type PermissionInfo,
  type RoleInfo,
  type RolesResponse,
} from './shared';

const exclusionsOf = (r: RoleInfo) => r.exclusions ?? [];

/** The roles (among `roles`) that exclude `permission`. */
const excludingRoles = (roles: RoleInfo[], permission: string) => roles.filter((r) => exclusionsOf(r).includes(permission)).map((r) => r.name);

/** The default grants every signed-in user holds: shown as an "Everyone (signed in)" entry with its own review action. */
function EveryoneEntry({
  defaults,
  roles,
  permissions,
  onSaved,
  ask,
}: {
  defaults: string[];
  roles: RoleInfo[];
  permissions: PermissionInfo[];
  onSaved(): void;
  ask: ReturnType<typeof useConfirm>['ask'];
}) {
  const { send } = useAdmin();
  const [draft, setDraft] = useState<string[] | null>(null);
  const options = permissions.filter((p) => !notDefaultable(p.name));

  const save = () => {
    if (!draft) return;
    const { added, removed } = diff(defaults, draft);
    if (!added.length && !removed.length) {
      setDraft(null);
      return;
    }
    ask({
      title: 'Save default grants',
      effects: [
        ...added.map((p) => {
          const excluded = excludingRoles(roles, p);
          return (
            <>
              Every signed-in user will gain <Code>{p}</Code>
              {excluded.length > 0 && <> except members of {names(excluded)}, which exclude{excluded.length === 1 ? 's' : ''} it</>}.
            </>
          );
        }),
        ...removed.map((p) => (
          <>
            Every signed-in user will lose <Code>{p}</Code> (unless they hold it another way).
          </>
        )),
        'The change takes effect on their next request.',
      ],
      confirmLabel: 'Save default grants',
      run: async () => {
        await send('PUT', '/defaults', { permissions: draft });
        setDraft(null);
        onSaved();
      },
    });
  };

  const title = 'Everyone (signed in)';
  if (draft) {
    return (
      <form
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <Group
          title={title}
          actions={
            <>
              <button className="button" type="submit">
                Review default grants…
              </button>
              <button className="button button-secondary" type="button" onClick={() => setDraft(null)}>
                Cancel
              </button>
            </>
          }
        >
          <CheckList legend="Granted to everyone signed in" options={options} selected={draft} onChange={setDraft} />
        </Group>
      </form>
    );
  }
  return (
    <Group
      title={title}
      actions={
        <button className="button button-secondary" type="button" onClick={() => setDraft(defaults)} aria-label="Edit default grants">
          Edit
        </button>
      }
    >
      <p>Every signed-in user holds these, except members of a role that excludes them. Not a role: nobody is added to it.</p>
      <p>Default grants: {defaults.length ? names(defaults) : <span className="muted">none</span>}</p>
    </Group>
  );
}

export default function RolesTab() {
  const { get, send } = useAdmin();
  const data = useLoad(async () => {
    const [roles, permissions] = await Promise.all([get<RolesResponse>('/roles'), get<{ permissions: PermissionInfo[] }>('/permissions')]);
    return {
      roles: roles.roles,
      defaults: roles.everyone?.permissions ?? [],
      permissions: permissions.permissions.filter((p) => p.name !== 'authenticated'),
    };
  });
  const { ask, dialog } = useConfirm();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [editing, setEditing] = useState<RoleInfo | null>(null);
  const [draftDescription, setDraftDescription] = useState('');
  const [draftPermissions, setDraftPermissions] = useState<string[]>([]);
  const [draftExclusions, setDraftExclusions] = useState<string[]>([]);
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
    setDraftExclusions(exclusionsOf(r));
  };

  const save = (r: RoleInfo) => {
    const { added, removed } = diff(r.permissions, draftPermissions);
    const excl = diff(exclusionsOf(r), draftExclusions);
    const descriptionChanged = draftDescription.trim() !== r.description;
    const members = plural(r.memberCount, 'member', 'members');
    const effects = [
      added.length > 0 && <>Every member of <Code>{r.name}</Code> will gain {names(added)}.</>,
      removed.length > 0 && <>Every member of <Code>{r.name}</Code> will lose {names(removed)} (unless they hold it another way).</>,
      excl.added.length > 0 && (
        <>
          The {members} of <Code>{r.name}</Code> will lose {names(excl.added)}, whatever grants it (excluded).
        </>
      ),
      excl.removed.length > 0 && (
        <>
          Members of <Code>{r.name}</Code> will no longer be excluded from {names(excl.removed)}: they hold it again where anything grants it.
        </>
      ),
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
        const exclusionsChanged = excl.added.length > 0 || excl.removed.length > 0;
        if (!exclusionsChanged) {
          if (added.length || removed.length) await send('PUT', `${path}/permissions`, { permissions: draftPermissions });
        } else {
          // A role never grants and excludes the same permission (the API refuses it), so
          // grants are removed first, then the exclusions set, then grants added.
          if (removed.length) await send('PUT', `${path}/permissions`, { permissions: r.permissions.filter((p) => !removed.includes(p)) });
          await send('PUT', `${path}/exclusions`, { permissions: draftExclusions });
          if (added.length) await send('PUT', `${path}/permissions`, { permissions: draftPermissions });
        }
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
          The role <Code>{r.name}</Code> and its {r.permissions.length} permission grant{r.permissions.length === 1 ? '' : 's'}
          {exclusionsOf(r).length > 0 && <> and {plural(exclusionsOf(r).length, 'exclusion', 'exclusions')}</>} will be deleted. This cannot be undone.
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
            <li key="everyone">
              <EveryoneEntry
                key={data.data.defaults.join(' ')}
                defaults={data.data.defaults}
                roles={data.data.roles}
                permissions={data.data.permissions}
                onSaved={data.reload}
                ask={ask}
              />
            </li>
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
                        locked={{
                          ...Object.fromEntries(draftExclusions.map((p) => [p, 'excluded by this role'])),
                          ...(r.name === 'admin' ? { admin: 'the admin role must keep it' } : {}),
                        }}
                      />
                      <CheckList
                        legend={`Excludes: members of ${r.name} never hold these, whatever grants them`}
                        tip="exclusion"
                        options={data.data!.permissions.filter((p) => !notDefaultable(p.name))}
                        selected={draftExclusions}
                        onChange={setDraftExclusions}
                        locked={Object.fromEntries(draftPermissions.map((p) => [p, 'granted by this role']))}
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
                    {exclusionsOf(r).length > 0 && <p>Excludes: {names(exclusionsOf(r))}</p>}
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
