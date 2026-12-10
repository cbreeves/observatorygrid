// SPDX-License-Identifier: Apache-2.0
import { useState, type FormEvent } from 'react';
import { Group, Stack, Toolbar } from '../ui';
import { CheckList, Code, ErrorNote, GuardedButton, diff, errorText, names, useAdmin, useConfirm, useLoad, type PermissionInfo, type RoleInfo } from './shared';

interface UserRef {
  sub: string;
  email: string | null;
  name: string | null;
  status: string | null;
  enabled: boolean;
}
interface UserDetail extends UserRef {
  roles: string[];
  /** Cognito's `<pool id>_<Provider>` groups: shown read-only, never edited. */
  providerGroups?: string[];
  directPermissions: string[];
  effectivePermissions: string[];
  /** Why each permission is held, and the roles that exclude it (absent from older responses). */
  permissions?: PermissionExplanation[];
  mfa: { enabled: boolean; methods: string[] };
}
type PermissionSource = { kind: 'implicit' } | { kind: 'default' } | { kind: 'direct' } | { kind: 'role'; role: string };
interface PermissionExplanation {
  name: string;
  sources: PermissionSource[];
  /** Roles that exclude it: the user does not hold it. */
  excludedBy: string[];
}

/** "us-east-1_AbC123_Facebook" -> "Facebook" (a pool id is `<region>_<id>`). */
const providerName = (group: string) => group.replace(/^[^_]+_[^_]+_/, '');

const label = (u: UserRef) => u.name || u.email || 'This user';

const sourceText = (s: PermissionSource) =>
  s.kind === 'implicit' ? 'every signed-in user' : s.kind === 'default' ? 'default grant to everyone' : s.kind === 'direct' ? 'direct grant' : `role ${s.role}`;

/** Where each permission comes from, and the roles that exclude it (it is then not held). */
export function sources(user: UserDetail, roles: RoleInfo[]): { permission: string; from: string[]; excludedBy: string[] }[] {
  if (user.permissions) {
    return user.permissions.map((p) => ({ permission: p.name, from: p.sources.map(sourceText), excludedBy: p.excludedBy }));
  }
  return user.effectivePermissions.map((permission) => {
    const from: string[] = [];
    if (permission === 'authenticated') from.push('every signed-in user');
    if (user.directPermissions.includes(permission)) from.push('direct grant');
    for (const r of roles) if (user.roles.includes(r.name) && r.permissions.includes(permission)) from.push(`role ${r.name}`);
    return { permission, from, excludedBy: [] };
  });
}

/**
 * What changing the user's roles to `draft` does to exclusions: permissions they
 * hold now that an added role excludes, and excluded ones no removed role excludes any more.
 */
export function exclusionEffects(user: UserDetail, roles: RoleInfo[], draft: string[]): { lose: { permission: string; role: string }[]; regain: string[] } {
  const exclusions = (name: string) => roles.find((r) => r.name === name)?.exclusions ?? [];
  const grants = (name: string) => roles.find((r) => r.name === name)?.permissions ?? [];
  const { added } = diff(user.roles, draft);
  const lose: { permission: string; role: string }[] = [];
  const losing = new Set<string>();
  for (const r of added) {
    for (const p of exclusions(r)) {
      if (!losing.has(p) && user.effectivePermissions.includes(p)) {
        lose.push({ permission: p, role: r });
        losing.add(p);
      }
    }
  }
  const regain: string[] = [];
  for (const p of user.permissions ?? []) {
    if (p.excludedBy.length === 0 || losing.has(p.name)) continue;
    // Still excluded by a role kept, or by an added one?
    if (draft.some((r) => exclusions(r).includes(p.name))) continue;
    // Still granted after the change: by something other than a removed role.
    const kept = p.sources.some((s) => s.kind !== 'role' || draft.includes(s.role)) || draft.some((r) => grants(r).includes(p.name));
    if (kept) regain.push(p.name);
  }
  return { lose, regain };
}

function UserDetailView({ sub, roles, permissions, me, onChanged }: { sub: string; roles: RoleInfo[]; permissions: PermissionInfo[]; me: string | null; onChanged(): void }) {
  const { get, send } = useAdmin();
  const detail = useLoad(() => get<UserDetail>(`/users/${encodeURIComponent(sub)}`));
  const { ask, dialog } = useConfirm();
  // Edits remember the loaded values they were made against and count only while those are still loaded.
  // No effect copies loaded values into state: an effect can run after the first click and overwrite it.
  const [edits, setEdits] = useState<{ base: string; roles?: string[]; grants?: string[] }>({ base: '' });
  const [notice, setNotice] = useState<string | null>(null);
  const user = detail.data;
  const base = user ? `${user.roles.join('\0')}\n${user.directPermissions.join('\0')}` : '';
  const current = edits.base === base ? edits : { base };
  const setEditedRoles = (roles: string[]) => setEdits({ ...current, roles });
  const setEditedGrants = (grants: string[]) => setEdits({ ...current, grants });

  if (!user) return detail.error ? <ErrorNote error={detail.error} /> : <p className="muted">Loading…</p>;
  const draftRoles = current.roles ?? user.roles;
  const draftGrants = current.grants ?? user.directPermissions;
  const self = user.sub === me;
  const who = label(user);
  const after = async () => {
    detail.reload();
    onChanged();
  };

  const saveRoles = () => {
    const { added, removed } = diff(user.roles, draftRoles);
    if (!added.length && !removed.length) return;
    const exclusion = exclusionEffects(user, roles, draftRoles);
    ask({
      title: `Change roles of ${who}`,
      effects: [
        ...added.map((r) => (
          <>
            {who} will gain <Code>{r}</Code>
            {roles.find((x) => x.name === r)?.permissions.length ? <> and its permissions {names(roles.find((x) => x.name === r)!.permissions)}</> : null}.
          </>
        )),
        ...removed.map((r) => (
          <>
            {who} will lose <Code>{r}</Code>
            {roles.find((x) => x.name === r)?.permissions.length ? <> and the permissions it gives (unless held another way)</> : null}.
          </>
        )),
        ...exclusion.lose.map(({ permission, role }) => (
          <>
            {who} will lose <Code>{permission}</Code> (excluded by <Code>{role}</Code>).
          </>
        )),
        ...exclusion.regain.map((p) => (
          <>
            {who} will hold <Code>{p}</Code> again (no longer excluded).
          </>
        )),
        'The change takes effect on their next request.',
      ],
      confirmLabel: 'Change roles',
      run: async () => {
        await send('PUT', `/users/${encodeURIComponent(sub)}/roles`, { roles: draftRoles });
        await after();
      },
    });
  };

  const saveGrants = () => {
    const { added, removed } = diff(user.directPermissions, draftGrants);
    if (!added.length && !removed.length) return;
    ask({
      title: `Change direct grants of ${who}`,
      effects: [
        ...added.map((p) => (
          <>
            {who} will gain <Code>{p}</Code>.
          </>
        )),
        ...removed.map((p) => (
          <>
            {who} will lose <Code>{p}</Code> as a direct grant (unless a role still gives it).
          </>
        )),
      ],
      confirmLabel: 'Change grants',
      run: async () => {
        await send('PUT', `/users/${encodeURIComponent(sub)}/permissions`, { permissions: draftGrants });
        await after();
      },
    });
  };

  const revoke = () =>
    ask({
      title: `Revoke access now: ${who}`,
      effects: [`${who}'s current sign-in tokens stop working immediately. They get new ones, with their current permissions, on their next request.`],
      confirmLabel: 'Revoke access now',
      run: async () => {
        await send('POST', `/users/${encodeURIComponent(sub)}/revoke`);
        setNotice(`Access revoked for ${who}.`);
      },
    });

  const signOut = () =>
    ask({
      title: `Sign out ${who} everywhere`,
      effects: [`${who} will be signed out of every browser and device, and must sign in again.`],
      confirmLabel: 'Sign out everywhere',
      run: async () => {
        await send('POST', `/users/${encodeURIComponent(sub)}/signout`);
        setNotice(`${who} was signed out everywhere.`);
      },
    });

  // A social-only account can't enrol TOTP, which admin requires: the API refuses (social_only_admin), so don't offer it.
  // One already holding admin stays editable, so the grant can be taken away.
  const socialOnly = user.status === 'EXTERNAL_PROVIDER';
  const provider = user.providerGroups?.length ? providerName(user.providerGroups[0]) : 'a social provider';
  const socialReason = `${provider} sign-in only: can't set up two-factor authentication, which admin requires`;
  const lockedRoles: Record<string, string> = {
    ...(socialOnly
      ? Object.fromEntries(roles.filter((r) => (r.name === 'admin' || r.permissions.includes('admin')) && !user.roles.includes(r.name)).map((r) => [r.name, socialReason]))
      : {}),
    ...(self && user.roles.includes('admin') ? { admin: 'you cannot remove your own admin role' } : {}),
  };
  const lockedGrants: Record<string, string> = {
    ...(socialOnly && !user.directPermissions.includes('admin') ? { admin: socialReason } : {}),
    ...(self && user.directPermissions.includes('admin') ? { admin: 'you cannot remove your own admin grant' } : {}),
  };

  return (
    <Stack gap={5} className="admin-user" aria-label={`User ${who}`} role="region">
      <header className="admin-user-head">
        <h3>{who}</h3>
        <dl className="admin-dl">
          <dt>Email</dt>
          <dd>{user.email ?? '—'}</dd>
          <dt>Status</dt>
          <dd>{user.status ?? '—'}{user.enabled ? '' : ' (disabled)'}</dd>
          <dt>Two-factor</dt>
          <dd>{user.mfa.enabled ? `On (${user.mfa.methods.join(', ')})` : 'Off'}</dd>
          {user.providerGroups && user.providerGroups.length > 0 && (
            <>
              <dt>Sign-in</dt>
              <dd>{user.providerGroups.map((g) => `Signs in with ${providerName(g)}`).join(', ')}</dd>
            </>
          )}
        </dl>
      </header>
      {notice && <p role="status">{notice}</p>}

      <Group title="Effective permissions">
        <ul className="admin-effective">
          {sources(user, roles).map((s) =>
            s.excludedBy.length > 0 ? (
              <li key={s.permission}>
                <del>
                  <Code>{s.permission}</Code>
                </del>{' '}
                <span className="hint">
                  excluded by {s.excludedBy.join(', ')} (would come via {s.from.join(', ') || 'unknown'})
                </span>
              </li>
            ) : (
              <li key={s.permission}>
                <Code>{s.permission}</Code> <span className="hint">via {s.from.join(', ') || 'unknown'}</span>
              </li>
            ),
          )}
        </ul>
      </Group>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          saveRoles();
        }}
      >
        <Group
          actions={
            <button className="button" type="submit">
              Review role changes…
            </button>
          }
        >
          <CheckList legend="Roles" options={roles} selected={draftRoles} onChange={setEditedRoles} locked={lockedRoles} />
        </Group>
      </form>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          saveGrants();
        }}
      >
        <Group
          actions={
            <button className="button" type="submit">
              Review grant changes…
            </button>
          }
        >
          <CheckList legend="Direct grants" options={permissions} selected={draftGrants} onChange={setEditedGrants} locked={lockedGrants} />
        </Group>
      </form>

      <Group
        title="Access and sessions"
        actions={
          <>
            <button type="button" className="button button-secondary" onClick={revoke}>
              Revoke access now
            </button>
            <GuardedButton
              className="button button-secondary"
              reason={self ? 'You cannot sign yourself out from here; use your own account settings.' : null}
              onClick={signOut}
            >
              Sign out everywhere
            </GuardedButton>
          </>
        }
      />
      {dialog}
    </Stack>
  );
}

export default function UsersTab() {
  const { get, me } = useAdmin();
  const lists = useLoad(async () => {
    const [roles, permissions] = await Promise.all([get<{ roles: RoleInfo[] }>('/roles'), get<{ permissions: PermissionInfo[] }>('/permissions')]);
    return { roles: roles.roles, permissions: permissions.permissions.filter((p) => p.name !== 'authenticated') };
  });
  const [q, setQ] = useState('');
  const [results, setResults] = useState<UserRef[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);

  const search = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      setResults((await get<{ users: UserRef[] }>(`/users?q=${encodeURIComponent(q.trim())}`)).users);
    } catch (err) {
      setError(errorText(err));
    }
  };

  return (
    <section aria-labelledby="users-h">
      <Stack gap={5}>
        <h2 id="users-h">Users</h2>
        <form onSubmit={(e) => void search(e)} role="search">
          <Toolbar>
            <label className="toolbar-field">
              Search by email
              <input className="control" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="start of an email address" autoComplete="off" />
            </label>
            <button className="button" type="submit" disabled={!q.trim()}>
              Search
            </button>
          </Toolbar>
        </form>
        <ErrorNote error={error ?? lists.error} />
        {results && results.length === 0 && <p className="muted">No users match.</p>}
        {results && results.length > 0 && (
          <Stack as="ul" gap={1} className="admin-results">
            {results.map((u) => (
              <li key={u.sub}>
                <button type="button" className="link-button" onClick={() => setSelected(u.sub)} aria-pressed={selected === u.sub}>
                  {u.email ?? u.sub}
                </button>
                {u.name && <span className="muted"> {u.name}</span>}
              </li>
            ))}
          </Stack>
        )}
        {selected && lists.data && (
          <UserDetailView key={selected} sub={selected} roles={lists.data.roles} permissions={lists.data.permissions} me={me} onChanged={() => undefined} />
        )}
      </Stack>
    </section>
  );
}
