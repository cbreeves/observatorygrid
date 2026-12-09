// SPDX-License-Identifier: Apache-2.0
import { useCallback, useEffect, useState } from 'react';
import { Stack, Toolbar } from '../ui';
import { Code, ErrorNote, errorText, useAdmin } from './shared';

type Person = { name: string | null; email: string | null };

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

export default function AuditTab() {
  const { get } = useAdmin();
  const [month, setMonth] = useState(currentMonth());
  const [entries, setEntries] = useState<Entry[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [people, setPeople] = useState<Record<string, Person | null>>({});

  const load = useCallback(
    async (cursor: string | null) => {
      setLoading(true);
      setError(null);
      try {
        const out = await get<{ entries: Entry[]; people: Record<string, Person | null>; next: string | null }>(`/audit?month=${encodeURIComponent(month)}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
        setEntries((prev) => (cursor ? [...prev, ...out.entries] : out.entries));
        setNext(out.next);
        setPeople((prev) => ({ ...(cursor ? prev : {}), ...out.people }));
      } catch (err) {
        setError(errorText(err));
      } finally {
        setLoading(false);
      }
    },
    [get, month],
  );

  useEffect(() => {
    void load(null);
  }, [load]);

  // `people` comes with the page: no entry means a pseudonym from erasure, null an account that no longer exists.
  const person = (sub: string) => {
    const p = people[sub];
    return p ? p.name || p.email || deletedName(sub) : deletedName(sub);
  };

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
