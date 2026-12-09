// SPDX-License-Identifier: Apache-2.0
import { useState } from 'react';
import { useAuth } from '../auth/AuthContext';
import { CheckList, Code, ErrorNote, useAdmin, useConfirm, useLoad, type RoleInfo } from './shared';

type FlagState = 'off' | 'roles' | 'everyone';

interface FlagInfo {
  name: string;
  description: string;
  removeWith: string;
  state: FlagState;
  roles: string[];
  updatedAt: string | null;
  updatedBy: string | null;
  everyoneRequires: string | null;
  everyoneAllowed: boolean;
  everyoneBlockedReason: string | null;
}
interface StaleInfo {
  name: string;
  state: FlagState;
  roles: string[];
  updatedAt: string | null;
  updatedBy: string | null;
}

/** "some-flag" → "Some flag". */
export const flagLabel = (name: string) => {
  const spaced = name.replace(/-/g, ' ');
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
};

/** The sentence a confirmation shows for moving a flag to a state. */
export function effectText(name: string, state: FlagState, roles: string[]): string {
  const label = flagLabel(name);
  if (state === 'everyone') return `${label} will be visible to everyone.`;
  if (state === 'roles') return `${label} will be visible to members of ${roles.join(', ')}.`;
  return `${label} will turn off for everyone.`;
}

const describe = (state: FlagState, roles: string[]) => (state === 'roles' ? `On for roles: ${roles.join(', ')}` : state === 'everyone' ? 'On for everyone' : 'Off');

const lastChange = (f: { updatedAt: string | null; updatedBy: string | null }) =>
  f.updatedAt ? (
    <>
      Last changed by <Code>{f.updatedBy ?? 'unknown'}</Code> on {f.updatedAt}
    </>
  ) : (
    'Never changed (off by default)'
  );

export default function FeaturesTab() {
  const { get, send } = useAdmin();
  const { refreshAccount } = useAuth();
  const data = useLoad(async () => {
    const [features, roles] = await Promise.all([
      get<{ flags: FlagInfo[]; stale: StaleInfo[] }>('/features'),
      get<{ roles: RoleInfo[] }>('/roles'),
    ]);
    return { ...features, roles: roles.roles };
  });
  const { ask, dialog } = useConfirm();
  const [notice, setNotice] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, { state: FlagState; roles: string[] }>>({});

  const draftOf = (f: FlagInfo) => drafts[f.name] ?? { state: f.state, roles: f.roles };
  const setDraft = (f: FlagInfo, next: Partial<{ state: FlagState; roles: string[] }>) =>
    setDrafts((d) => ({ ...d, [f.name]: { ...draftOf(f), ...next } }));

  /** After a change: tell the admin when it applies and refresh their own features. */
  const changed = async (message: string) => {
    setNotice(message);
    data.reload();
    await refreshAccount().catch(() => undefined);
  };

  const review = (f: FlagInfo) => {
    const d = draftOf(f);
    const body = d.state === 'roles' ? { state: d.state, roles: d.roles } : { state: d.state };
    ask({
      title: `Change ${flagLabel(f.name)}`,
      effects: [effectText(f.name, d.state, d.roles), 'The change takes effect within about 10 seconds.'],
      confirmLabel: 'Change feature',
      run: async () => {
        await send('PUT', `/features/${encodeURIComponent(f.name)}`, body);
        setDrafts(({ [f.name]: _dropped, ...rest }) => rest);
        await changed(`${flagLabel(f.name)} changed. It takes effect within about 10 seconds.`);
      },
    });
  };

  const removeStale = (s: StaleInfo) =>
    ask({
      title: `Delete stored state of ${s.name}`,
      effects: [
        <>
          The stored state of <Code>{s.name}</Code> ({describe(s.state, s.roles)}) will be deleted. It is no longer declared, so this changes nothing for visitors.
        </>,
      ],
      confirmLabel: 'Delete state',
      run: async () => {
        await send('DELETE', `/features/${encodeURIComponent(s.name)}`);
        await changed(`Stored state of ${s.name} deleted.`);
      },
    });

  return (
    <section aria-labelledby="features-h">
      <h2 id="features-h">Features</h2>
      <p className="muted">Turn a feature off, on for chosen roles (a beta), or on for everyone. Changes take effect within about 10 seconds.</p>
      <ErrorNote error={data.error} />
      {notice && <p role="status">{notice}</p>}
      {data.loading && !data.data && <p className="muted">Loading…</p>}
      {data.data && (
        <>
          <ul className="admin-cards">
            {data.data.flags.map((f) => {
              const d = draftOf(f);
              const unchanged = d.state === f.state && (d.state !== 'roles' || d.roles.join(' ') === f.roles.join(' '));
              const invalid = d.state === 'roles' && d.roles.length === 0;
              const blocked = !f.everyoneAllowed ? (f.everyoneBlockedReason ?? 'Not allowed yet.') : null;
              return (
                <li key={f.name} className="panel" aria-label={f.name}>
                  <h3>
                    <Code>{f.name}</Code>
                  </h3>
                  <p>{f.description}</p>
                  <p>
                    Current state: <strong>{describe(f.state, f.roles)}</strong>
                  </p>
                  <p className="hint">
                    {lastChange(f)}. Removed with ticket <Code>{f.removeWith}</Code>.
                  </p>
                  <fieldset className="admin-checks">
                    <legend>State of {f.name}</legend>
                    {(['off', 'roles', 'everyone'] as const).map((s) => (
                      <label key={s} className="checkbox">
                        <input
                          type="radio"
                          name={`state-${f.name}`}
                          checked={d.state === s}
                          disabled={s === 'everyone' && !f.everyoneAllowed}
                          onChange={() => setDraft(f, { state: s })}
                        />
                        <span>{s === 'off' ? 'Off' : s === 'roles' ? 'Chosen roles' : 'Everyone'}</span>
                      </label>
                    ))}
                    {blocked && <span className="hint">Everyone is unavailable: {blocked}</span>}
                  </fieldset>
                  {d.state === 'roles' && (
                    <CheckList
                      legend={`Roles for ${f.name}`}
                      options={data.data!.roles.map((r) => ({ name: r.name }))}
                      selected={d.roles}
                      onChange={(roles) => setDraft(f, { roles })}
                    />
                  )}
                  <div className="actions">
                    <button className="button" type="button" disabled={unchanged || invalid} onClick={() => review(f)} aria-label={`Review change to ${f.name}`}>
                      Review change…
                    </button>
                    {invalid && <span className="hint">Choose at least one role.</span>}
                  </div>
                </li>
              );
            })}
          </ul>
          {data.data.stale.length > 0 && (
            <>
              <h3>Stale states</h3>
              <p className="muted">These flags are no longer declared in code. Their stored state has no effect.</p>
              <ul className="admin-cards">
                {data.data.stale.map((s) => (
                  <li key={s.name} className="panel" aria-label={`stale ${s.name}`}>
                    <h4>
                      <Code>{s.name}</Code>
                    </h4>
                    <p>
                      {describe(s.state, s.roles)}. <span className="hint">{lastChange(s)}.</span>
                    </p>
                    <button className="button button-quiet" type="button" onClick={() => removeStale(s)} aria-label={`Delete ${s.name}`}>
                      Delete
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

