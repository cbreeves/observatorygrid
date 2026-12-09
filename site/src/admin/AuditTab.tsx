// SPDX-License-Identifier: Apache-2.0
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError } from '../auth/api';
import { Stack, Toolbar } from '../ui';
import { Code, ErrorNote, errorText, useAdmin } from './shared';

interface Entry {
  id: string;
  at: string;
  actorSub: string;
  action: string;
  target: string;
  targetSub?: string;
  before?: unknown;
  after?: unknown;
}

const currentMonth = () => new Date().toISOString().slice(0, 7);
const PSEUDONYM_PREFIX = 'deleted-user-';
/** Erasure replaces a deleted user's sub with `deleted-user-<uuid>` (api/src/lib/erasure.ts); show either form shortened. */
const deletedName = (sub: string) =>
  `${PSEUDONYM_PREFIX}${(sub.startsWith(PSEUDONYM_PREFIX) ? sub.slice(PSEUDONYM_PREFIX.length) : sub).slice(0, 8)}`;

/** A user's name looked up live; `deleted-user-…` when the account no longer exists. Cached per mount. */
export function useNames() {
  const { get } = useAdmin();
  const [known, setKnown] = useState<Record<string, string>>({});
  const asked = useRef(new Set<string>());
  const lookup = useCallback(
    (subs: string[]) => {
      for (const sub of subs) {
        if (asked.current.has(sub)) continue;
        asked.current.add(sub);
        if (sub.startsWith(PSEUDONYM_PREFIX)) {
          // Already pseudonymized by erasure: there is no account to look up.
          setKnown((k) => ({ ...k, [sub]: deletedName(sub) }));
          continue;
        }
        get<{ name: string | null; email: string | null }>(`/users/${encodeURIComponent(sub)}`).then(
          (u) => setKnown((k) => ({ ...k, [sub]: u.name || u.email || deletedName(sub) })),
          (err) => setKnown((k) => ({ ...k, [sub]: err instanceof ApiError && err.status === 404 ? deletedName(sub) : `user ${sub.slice(0, 8)}…` })),
        );
      }
    },
    [get],
  );
  return { known, lookup };
}

export default function AuditTab() {
  const { get } = useAdmin();
  const [month, setMonth] = useState(currentMonth());
  const [entries, setEntries] = useState<Entry[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const { known, lookup } = useNames();

  const load = useCallback(
    async (cursor: string | null) => {
      setLoading(true);
      setError(null);
      try {
        const out = await get<{ entries: Entry[]; next: string | null }>(`/audit?month=${encodeURIComponent(month)}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
        setEntries((prev) => (cursor ? [...prev, ...out.entries] : out.entries));
        setNext(out.next);
        lookup(out.entries.flatMap((e) => [e.actorSub, ...(e.targetSub ? [e.targetSub] : [])]));
      } catch (err) {
        setError(errorText(err));
      } finally {
        setLoading(false);
      }
    },
    [get, month, lookup],
  );

  useEffect(() => {
    void load(null);
  }, [load]);

  const person = (sub: string) => known[sub] ?? 'looking up…';

  return (
    <section aria-labelledby="audit-h">
      <Stack gap={5}>
        <h2 id="audit-h">Audit</h2>
        <Toolbar>
          <label className="toolbar-field">
            Month
            <input className="control" type="month" value={month} max={currentMonth()} onChange={(e) => e.target.value && setMonth(e.target.value)} />
          </label>
        </Toolbar>
        <ErrorNote error={error} />
        {loading && entries.length === 0 && <p className="muted">Loading…</p>}
        {!loading && !error && entries.length === 0 && <p className="muted">No changes were recorded in {month}.</p>}
        {entries.length > 0 && (
          <ol className="admin-audit" reversed>
            {entries.map((e) => (
              <li key={e.id}>
                <time dateTime={e.at}>{new Date(e.at).toLocaleString()}</time> <strong>{person(e.actorSub)}</strong> <Code>{e.action}</Code>{' '}
                {e.targetSub ? <strong>{person(e.targetSub)}</strong> : <Code>{e.target}</Code>}
                {(e.before !== undefined || e.after !== undefined) && (
                  <details>
                    <summary>Details</summary>
                    <pre>{JSON.stringify({ before: e.before, after: e.after }, null, 2)}</pre>
                  </details>
                )}
              </li>
            ))}
          </ol>
        )}
        {next && (
          <Toolbar>
            <button className="button button-secondary" type="button" disabled={loading} onClick={() => void load(next)}>
              Load older entries
            </button>
          </Toolbar>
        )}
      </Stack>
    </section>
  );
}
