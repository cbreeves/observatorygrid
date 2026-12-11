// SPDX-License-Identifier: Apache-2.0
// What changed in a published request (docs/design/science-requests.md §6, T-132): the edit of a field observers
// matched against (targets, time, constraints, location, requirements) asks every commitment to re-check, and the
// commitment keeps the list of changes so the observer can see what changed. Shared by the API (which stores the
// list on the commitment) and the site (which shows it in My commitments).
//
// Every value here is the researcher's own request content, which observers of a published request already see;
// nothing about any observer is in it. A value is kept only when it is small (VALUE_LIMIT characters of JSON), so
// a commitment item stays far below DynamoDB's item size whatever the request holds; a larger value (a long window
// list or an occultation path) is listed as changed, without values.
import type { RequestInput } from './types.ts';

export const CHANGE_FIELDS = ['targets', 'time', 'constraints', 'location', 'requirements'] as const;
export type ChangeField = (typeof CHANGE_FIELDS)[number];
export type ChangeKind = 'added' | 'removed' | 'changed';

export interface RequestChange {
  field: ChangeField;
  /** The requirement key, the constraint, `path` or `region`, or the target's name; none for `time`. */
  key?: string;
  change: ChangeKind;
  /** The value before (not for `added`), when small. A requirement's is `{ value, strength }`. */
  before?: unknown;
  /** The value after (not for `removed`), when small. */
  after?: unknown;
}

/** The largest value (characters of JSON) a change keeps. */
export const VALUE_LIMIT = 300;
/** At most this many changes are kept: every field and key of a request fits (50 targets, 22 requirements, …). */
export const CHANGES_LIMIT = 100;

const json = (v: unknown) => JSON.stringify(v);
const same = (a: unknown, b: unknown) => json(a) === json(b);
const small = (v: unknown): boolean => v !== undefined && json(v).length <= VALUE_LIMIT;

function entry(field: ChangeField, key: string | undefined, before: unknown, after: unknown): RequestChange | undefined {
  if (before === undefined && after === undefined) return undefined;
  if (before !== undefined && after !== undefined && same(before, after)) return undefined;
  const change: ChangeKind = before === undefined ? 'added' : after === undefined ? 'removed' : 'changed';
  return {
    field,
    ...(key !== undefined ? { key } : {}),
    change,
    ...(small(before) ? { before } : {}),
    ...(small(after) ? { after } : {}),
  };
}

/** Pairs two keyed lists in order: the n-th item with a key on one side goes with the n-th with that key on the other. */
function byKey<T>(before: readonly T[], after: readonly T[], keyOf: (x: T) => string): [string, T | undefined, T | undefined][] {
  const index = (xs: readonly T[]) => {
    const seen = new Map<string, number>();
    return xs.map((x) => {
      const k = keyOf(x);
      const n = seen.get(k) ?? 0;
      seen.set(k, n + 1);
      return [`${k}\u0000${n}`, k, x] as const;
    });
  };
  const out = new Map<string, [string, T | undefined, T | undefined]>();
  for (const [id, k, x] of index(before)) out.set(id, [k, x, undefined]);
  for (const [id, k, x] of index(after)) {
    const prev = out.get(id);
    out.set(id, [k, prev?.[1], x]);
  }
  return [...out.values()];
}

const push = (out: RequestChange[], c: RequestChange | undefined) => {
  if (c) out.push(c);
};

/** The changes from one version of a request to the next, in the order of CHANGE_FIELDS. */
export function diffRequest(before: Pick<RequestInput, ChangeField>, after: Pick<RequestInput, ChangeField>): RequestChange[] {
  const out: RequestChange[] = [];
  for (const [name, b, a] of byKey(before.targets ?? [], after.targets ?? [], (t) => t.name)) push(out, entry('targets', name, b, a));
  push(out, entry('time', undefined, before.time, after.time));
  const cb = (before.constraints ?? {}) as unknown as Record<string, unknown>;
  const ca = (after.constraints ?? {}) as unknown as Record<string, unknown>;
  for (const k of [...new Set([...Object.keys(cb), ...Object.keys(ca)])]) push(out, entry('constraints', k, cb[k], ca[k]));
  const lb = (before.location ?? {}) as Record<string, unknown>;
  const la = (after.location ?? {}) as Record<string, unknown>;
  for (const k of ['path', 'region']) push(out, entry('location', k, lb[k], la[k]));
  const req = (r: { value: unknown; strength: string } | undefined) => (r ? { value: r.value, strength: r.strength } : undefined);
  for (const [key, b, a] of byKey(before.requirements ?? [], after.requirements ?? [], (r) => r.key)) push(out, entry('requirements', key, req(b), req(a)));
  return out.slice(0, CHANGES_LIMIT);
}

const idOf = (c: RequestChange) => `${c.field}\u0000${c.key ?? ''}`;

/**
 * The changes since the observer committed, after another edit: an earlier change and a later one to the same field
 * and key make one, from the first `before` to the last `after`. Added then removed, or changed back to the same
 * value, drops out. The result is in the order of CHANGE_FIELDS.
 */
export function mergeChanges(earlier: readonly RequestChange[], later: readonly RequestChange[]): RequestChange[] {
  const out = new Map<string, RequestChange>();
  for (const c of earlier) out.set(idOf(c), c);
  for (const c of later) {
    const first = out.get(idOf(c));
    if (!first) {
      out.set(idOf(c), c);
      continue;
    }
    const hadBefore = first.change !== 'added';
    const hasAfter = c.change !== 'removed';
    if (!hadBefore && !hasAfter) {
      out.delete(idOf(c));
      continue;
    }
    if (hadBefore && hasAfter && 'before' in first && 'after' in c && same(first.before, c.after)) {
      out.delete(idOf(c));
      continue;
    }
    const { before: _b, after: _a, ...rest } = c;
    out.set(idOf(c), {
      ...rest,
      change: !hadBefore ? 'added' : !hasAfter ? 'removed' : 'changed',
      ...('before' in first ? { before: first.before } : {}),
      ...('after' in c ? { after: c.after } : {}),
    });
  }
  const order = (c: RequestChange) => CHANGE_FIELDS.indexOf(c.field);
  return [...out.values()].sort((x, y) => order(x) - order(y)).slice(0, CHANGES_LIMIT);
}
