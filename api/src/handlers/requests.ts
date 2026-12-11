// SPDX-License-Identifier: Apache-2.0
// Science requests (docs/design/science-requests.md §3.6, §8, §9): researchers create, edit, publish, close and
// cancel their requests; admins list and unpublish them; published requests expire on their own, on read and in a
// daily sweep (the same function, invoked by an EventBridge schedule). Observers search, see, commit to and withdraw
// from requests, and see researcher details under §7 (lib/request-observers.ts, §6, §7). Every route is behind the
// `requests` flag.
//
// RequestsTable, pk REQ#<id>:
//   META               the request: ownerSub, status, data (the validated RequestInput), version, timestamps
//                      (createdAt, updatedAt, publishedAt, closedAt, cancelledAt, expiredAt), changedAt (the last
//                      confirmed change to a published request's targets, time, constraints, location or
//                      requirements) and moderation ({ reason, at }: the last unpublish, shown to the researcher).
//   COMMIT#<observer>  commitments (layout in lib/request-observers.ts). This module marks them `needs-recheck`
//                      (with what changed, `recheckChanges`) and deletes them.
//   COMP#<nn>          comparison stars per target (layout in lib/comparison-stars.ts; photometry.md §2 decision 3):
//                      fetched from AAVSO VSP on publish and on an edit while published, refreshed by the daily sweep.
// Indexes: by-status (status, publishedAt), by-owner (ownerSub, updatedAt), by-observer (observerSub, committedAt).
//
// The owner is checked in code: another researcher's request answers 404, exactly like a missing one.
import { randomUUID } from 'node:crypto';
import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import { DeleteCommand, PutCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { isCancelled } from '../lib/applications.ts';
import { COMPARISON_LIMITS, refreshComparisons, type RefreshResult } from '../lib/comparison-stars.ts';
import { AuthzStore } from '../lib/authz.ts';
import { config } from '../lib/config.ts';
import { HttpError, json, type Result } from '../lib/http.ts';
import { kmsClient } from '../lib/kms.ts';
import { api, type AuthedRoute, type Principal, type Routes } from '../lib/middleware.ts';
import { commitmentCount, displayNameOf, observerHandlers, ownerCommitments } from '../lib/request-observers.ts';
import {
  COMMIT_PREFIX, conflict, DAY_MS, detailed, DetailedError, expireIfDue, getRequest, ID, invalid, isActive, isPastDue,
  loadOwned, MATERIAL_FIELDS, META_SK, notFound, now, ownedBy, pathId, pkOf, plain, queryAll, REQUESTS_LIMITS, retainResponses, withStatus,
  wrongStatus, type Raw, type RequestsDeps, type StoredRequest,
} from '../lib/requests-store.ts';
import { RESP_PREFIX } from '../lib/response-files.ts';
import { ENDED_STATUSES } from '../lib/response-retention.ts';
import { ddb } from '../lib/sessions.ts';
import { count } from '../lib/usage.ts';
import { usableComparisonSources } from '../../../shared/photometry/comparison-sources.ts';
import { diffRequest, mergeChanges, validateRequest, type RequestChange, type RequestInput, type RequestStatus } from '../../../shared/requests/index.ts';

export { COMMIT_PREFIX, INDEXES, isPastDue, MATERIAL_FIELDS, META_SK, pkOf, REQUESTS_LIMITS, type RequestsDeps, type StoredRequest } from '../lib/requests-store.ts';

// ------------------------------------------------------------ views

/** The request as its owner sees it: what they wrote plus its state. Never another user's sub. */
function ownerView(r: StoredRequest): Raw {
  return plain({
    ...r.data,
    id: r.id,
    status: r.status,
    version: r.version,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    publishedAt: r.publishedAt,
    closedAt: r.closedAt,
    cancelledAt: r.cancelledAt,
    expiredAt: r.expiredAt,
    changedAt: r.changedAt,
    moderation: r.moderation,
  });
}

const adminView = (r: StoredRequest): Raw => ({ ...ownerView(r), ownerSub: r.ownerSub });

// ------------------------------------------------------------ researcher routes

async function listMine(deps: RequestsDeps, principal: Principal): Promise<Result> {
  const mine = await Promise.all((await ownedBy(deps, principal.sub)).map((r) => expireIfDue(deps, r)));
  mine.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
  const at = deps.clock();
  // Counted on read (one consistent Query per request that has been open; drafts can't have commitments): a stored
  // count would have to follow every commit, withdrawal, delete and erasure, and the page is small (at most 20).
  const counts = await Promise.all(mine.map((r) => (r.status === 'draft' ? 0 : commitmentCount(deps, r.id))));
  return json(200, {
    requests: mine.map((r, i) => ({ ...ownerView(r), commitments: counts[i] })),
    active: mine.filter((r) => isActive(r, at)).length,
    limits: { active: REQUESTS_LIMITS.active },
  });
}

function validated(deps: RequestsDeps, body: Raw): RequestInput {
  const result = validateRequest(body, deps.clock());
  if (!result.ok) throw invalid(result.errors);
  return result.value;
}

async function create(deps: RequestsDeps, principal: Principal, body: Raw): Promise<Result> {
  const data = validated(deps, body);
  const at = deps.clock();
  const active = (await ownedBy(deps, principal.sub)).filter((r) => isActive(r, at)).length;
  if (active >= REQUESTS_LIMITS.active) {
    throw new HttpError(409, 'limit', `You can have at most ${REQUESTS_LIMITS.active} draft and published requests. Close, cancel or delete one first.`);
  }
  const id = deps.newId();
  const iso = new Date(at).toISOString();
  const item: StoredRequest = {
    pk: pkOf(id),
    sk: META_SK,
    id,
    ownerSub: principal.sub,
    status: 'draft',
    data: plain(data),
    version: 1,
    createdAt: iso,
    updatedAt: iso,
  };
  try {
    await deps.db.send(new PutCommand({ TableName: deps.table, Item: item as unknown as Raw, ConditionExpression: 'attribute_not_exists(pk)' }));
  } catch (err) {
    if (isCancelled(err)) throw conflict();
    throw err;
  }
  count('event', 'requests.created');
  return json(201, { request: ownerView(item) });
}

/**
 * GET /api/requests/{id}, for both audiences: the owner (requests:create) gets their own request as they wrote it;
 * an observer gets the observer view (published, or one they committed to) with the checklist per pair. A researcher
 * who isn't an observer asking for someone else's request gets 404, as before; anyone else 403.
 */
async function getOne(deps: RequestsDeps, principal: Principal, id: string | undefined): Promise<Result> {
  if (principal.has(REQUESTS_CREATE) && id && ID.test(id)) {
    const r = await getRequest(deps, id);
    if (r && r.ownerSub === principal.sub) return json(200, { request: ownerView(await expireIfDue(deps, r)) });
  }
  if (principal.has(OBSERVER)) return observerHandlers.detail(deps, principal, id);
  if (principal.has(REQUESTS_CREATE)) throw notFound();
  throw new HttpError(403, 'forbidden', 'You do not have permission to do that.');
}

async function listCommitments(deps: RequestsDeps, principal: Principal, id: string | undefined): Promise<Result> {
  return ownerCommitments(deps, await loadOwned(deps, principal, id));
}

// ------------------------------------------------------------ comparison stars

/**
 * Brings the request's COMP# items in line with its targets (lib/comparison-stars.ts) until `deadline`. Best effort:
 * a source failure is stored by refreshComparisons, and anything else (DynamoDB) is logged by name only and left to
 * the daily sweep, so it never fails the publish, edit or sweep that called it. Nothing happens without a fetcher or
 * when AAVSO VSP is not a usable source (T-119 can switch it off in shared/photometry/comparison-sources.ts).
 */
async function refreshStars(
  deps: RequestsDeps,
  r: Pick<StoredRequest, 'id' | 'data'>,
  deadline: number,
  sweep = false,
): Promise<RefreshResult | undefined> {
  if (!deps.fetcher || !usableComparisonSources().includes('aavso-vsp')) return undefined;
  try {
    return await refreshComparisons({ db: deps.db, table: deps.table, fetcher: deps.fetcher, clock: deps.clock }, r, deadline, sweep);
  } catch (err) {
    console.error(JSON.stringify({ event: 'comparison-refresh-failed', error: err instanceof Error ? err.name : 'unknown' }));
    return undefined;
  }
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Commitments to the request that stand as `committed` become `needs-recheck` ("request changed: please re-check",
 * §3.6) and keep what changed (`recheckChanges`, T-132). One already `needs-recheck` keeps its `recheckSince` and
 * has the new changes merged into its list (from what it committed to, to now). Each update is conditional, so a
 * commitment changed or withdrawn meanwhile is left alone (a re-check settled meanwhile stays settled). Returns how many were newly marked.
 */
async function markRecheck(deps: RequestsDeps, id: string, iso: string, changes: RequestChange[]): Promise<number> {
  const commitments = await queryAll(deps, {
    KeyConditionExpression: 'pk = :pk AND begins_with(sk, :c)',
    ExpressionAttributeValues: { ':pk': pkOf(id), ':c': COMMIT_PREFIX },
    ConsistentRead: true,
  });
  let marked = 0;
  for (const c of commitments) {
    if (c.status !== 'committed' && c.status !== 'needs-recheck') continue;
    const fresh = c.status === 'committed';
    const earlier = Array.isArray(c.recheckChanges) ? (c.recheckChanges as RequestChange[]) : [];
    try {
      await deps.db.send(
        new UpdateCommand({
          TableName: deps.table,
          Key: { pk: c.pk, sk: c.sk },
          ...(fresh
            ? {
                UpdateExpression: 'SET #s = :recheck, recheckSince = :at, recheckChanges = :changes',
                ConditionExpression: '#s = :committed',
                ExpressionAttributeValues: { ':recheck': 'needs-recheck', ':committed': 'committed', ':at': iso, ':changes': changes },
              }
            : {
                UpdateExpression: 'SET recheckChanges = :changes',
                ConditionExpression: '#s = :recheck AND updatedAt = :updated',
                ExpressionAttributeValues: { ':recheck': 'needs-recheck', ':changes': mergeChanges(earlier, changes), ':updated': c.updatedAt },
              }),
          ExpressionAttributeNames: { '#s': 'status' },
        }),
      );
      if (fresh) marked++;
    } catch (err) {
      if (!isCancelled(err)) throw err;
    }
  }
  return marked;
}

async function update(deps: RequestsDeps, principal: Principal, id: string | undefined, body: Raw): Promise<Result> {
  const r = await loadOwned(deps, principal, id);
  if (r.status !== 'draft' && r.status !== 'published') throw wrongStatus(r.status, 'edited');
  if (body.version !== undefined && body.version !== r.version) throw conflict();
  const data = plain(validated(deps, body));

  // Published: a change to what observers matched against needs the researcher's confirmation.
  const changed = r.status === 'published' ? MATERIAL_FIELDS.filter((f) => !same(r.data[f], data[f])) : [];
  if (changed.length && body.confirm !== true) {
    throw new DetailedError(
      409,
      'confirm_required',
      'This changes what observers matched against. Confirm, and everyone who committed will be asked to re-check.',
      { changed },
    );
  }

  const iso = now(deps);
  try {
    await deps.db.send(
      new UpdateCommand({
        TableName: deps.table,
        Key: { pk: pkOf(r.id), sk: META_SK },
        UpdateExpression: `SET #d = :data, updatedAt = :at, #v = #v + :one${changed.length ? ', changedAt = :at' : ''}`,
        ConditionExpression: '#s = :status AND #v = :version',
        ExpressionAttributeNames: { '#d': 'data', '#s': 'status', '#v': 'version' },
        ExpressionAttributeValues: { ':data': data, ':at': iso, ':one': 1, ':status': r.status, ':version': r.version },
      }),
    );
  } catch (err) {
    if (isCancelled(err)) throw conflict();
    throw err;
  }
  const recheck = changed.length ? await markRecheck(deps, r.id, iso, plain(diffRequest(r.data, data))) : 0;
  const next: StoredRequest = { ...r, data, updatedAt: iso, version: r.version + 1, ...(changed.length ? { changedAt: iso } : {}) };
  // A moved, added or removed target changes the comparison stars the analysis will use.
  if (r.status === 'published') await refreshStars(deps, next, deps.clock() + COMPARISON_LIMITS.requestBudgetMs);
  return json(200, { request: ownerView(next), changed, recheck });
}

/** Deletes every item under the request's pk except META (commitments), one by one. */
async function deleteChildren(deps: RequestsDeps, id: string): Promise<void> {
  const rows = await queryAll(deps, {
    KeyConditionExpression: 'pk = :pk',
    ExpressionAttributeValues: { ':pk': pkOf(id) },
    ProjectionExpression: 'pk, sk',
    ConsistentRead: true,
  });
  for (const row of rows) {
    if (row.sk === META_SK) continue;
    await deps.db.send(new DeleteCommand({ TableName: deps.table, Key: { pk: row.pk, sk: row.sk } }));
  }
}

/**
 * Whether the request has responses (request-responses.md §8; T-124): a draft that was published before may. Keys
 * only, one item: the close hook's read-only access to ResponsesTable (pk, sk, retainUntil) and nothing more.
 */
async function hasResponses(deps: RequestsDeps, id: string): Promise<boolean> {
  if (!deps.responsesTable) return false;
  const out = (await deps.db.send(
    new QueryCommand({
      TableName: deps.responsesTable,
      KeyConditionExpression: 'pk = :pk AND begins_with(sk, :p)',
      ExpressionAttributeValues: { ':pk': pkOf(id), ':p': RESP_PREFIX },
      ProjectionExpression: 'pk, sk',
      Select: 'SPECIFIC_ATTRIBUTES',
      Limit: 1,
      ConsistentRead: true,
    }),
  )) as { Items?: Raw[] };
  return (out.Items ?? []).length > 0;
}

async function remove(deps: RequestsDeps, principal: Principal, id: string | undefined): Promise<Result> {
  const r = await loadOwned(deps, principal, id);
  if (r.status !== 'draft') throw wrongStatus(r.status, 'deleted (only drafts can be)');
  // Deleting it would orphan its responses' items and files (T-124). A draft takes no new responses, so none can
  // appear between this check and the delete (conditional on still being this draft).
  if (await hasResponses(deps, r.id)) {
    throw new HttpError(
      409,
      'has_responses',
      'Observers have responded to this request, so it can’t be deleted. Cancel it instead: the responses stay with it, and their files are kept for one year.',
    );
  }
  try {
    await deps.db.send(
      new DeleteCommand({
        TableName: deps.table,
        Key: { pk: pkOf(r.id), sk: META_SK },
        ConditionExpression: '#s = :draft AND #v = :version',
        ExpressionAttributeNames: { '#s': 'status', '#v': 'version' },
        ExpressionAttributeValues: { ':draft': 'draft', ':version': r.version },
      }),
    );
  } catch (err) {
    if (isCancelled(err)) throw conflict();
    throw err;
  }
  // A draft that was published before (and unpublished) may have commitments.
  await deleteChildren(deps, r.id);
  count('event', 'requests.deleted');
  return json(200, { deleted: true });
}

type Action = 'publish' | 'close' | 'cancel';

const TRANSITIONS: Record<Action, { from: readonly RequestStatus[]; to: RequestStatus; stamp: keyof StoredRequest; verb: string }> = {
  publish: { from: ['draft'], to: 'published', stamp: 'publishedAt', verb: 'published' },
  close: { from: ['published'], to: 'closed', stamp: 'closedAt', verb: 'closed' },
  cancel: { from: ['draft', 'published'], to: 'cancelled', stamp: 'cancelledAt', verb: 'cancelled' },
};

async function transition(deps: RequestsDeps, principal: Principal, id: string | undefined, action: Action): Promise<Result> {
  const t = TRANSITIONS[action];
  const r = await loadOwned(deps, principal, id);
  if (!t.from.includes(r.status)) throw wrongStatus(r.status, t.verb);
  const iso = now(deps);

  let data = r.data;
  if (action === 'publish') {
    // Checked again as of now (e.g. how far ahead it may be), and refused if there is nothing left to observe.
    data = plain(validated(deps, r.data as unknown as Raw));
    if (isPastDue({ data, publishedAt: iso }, deps.clock())) {
      throw new HttpError(409, 'past', "This request's time has passed. Change its time, then publish it.");
    }
  }

  const sets = ['#s = :to', `${String(t.stamp)} = :at`, 'updatedAt = :at', '#v = #v + :one'];
  const values: Raw = { ':to': t.to, ':at': iso, ':one': 1, ':from': r.status, ':version': r.version };
  if (action === 'publish') {
    sets.push('#d = :data');
    values[':data'] = data;
  }
  try {
    await deps.db.send(
      new UpdateCommand({
        TableName: deps.table,
        Key: { pk: pkOf(r.id), sk: META_SK },
        // Publishing again settles an earlier unpublish.
        UpdateExpression: `SET ${sets.join(', ')}${action === 'publish' ? ' REMOVE moderation' : ''}`,
        ConditionExpression: '#s = :from AND #v = :version',
        ExpressionAttributeNames: { '#s': 'status', '#v': 'version', ...(action === 'publish' ? { '#d': 'data' } : {}) },
        ExpressionAttributeValues: values,
      }),
    );
  } catch (err) {
    if (isCancelled(err)) throw conflict();
    throw err;
  }
  count('event', `requests.${t.verb}`);
  const next: StoredRequest = { ...r, data, status: t.to, [t.stamp]: iso, updatedAt: iso, version: r.version + 1 };
  if (action === 'publish') delete next.moderation;
  // Leaving `published` starts the retention of its responses' files (request-responses.md §8).
  if (action !== 'publish') await retainResponses(deps, next, false);
  else await refreshStars(deps, next, deps.clock() + COMPARISON_LIMITS.requestBudgetMs);
  return json(200, { request: ownerView(next) });
}

// ------------------------------------------------------------ moderation

/** Published requests, and those published in the last `recentDays` that are no longer (§9, admin Requests tab). */
async function listForModeration(deps: RequestsDeps): Promise<Result> {
  const since = new Date(deps.clock() - REQUESTS_LIMITS.recentDays * DAY_MS).toISOString();
  const [published, ...recent] = await Promise.all([
    withStatus(deps, 'published'),
    ...(['draft', 'closed', 'cancelled', 'expired'] as const).map((s) => withStatus(deps, s, since)),
  ]);
  const current = await Promise.all(published.map((r) => expireIfDue(deps, r)));
  // An expiry just marked may also be listed under `expired` by the (eventually consistent) index.
  const byId = new Map<string, StoredRequest>();
  for (const r of [...recent.flat(), ...current]) byId.set(r.id, r);
  const requests = [...byId.values()].sort((a, b) => String(b.publishedAt).localeCompare(String(a.publishedAt)) || a.id.localeCompare(b.id));
  // Names and counts are looked up on read, one profile Get per owner and one Query per non-draft request.
  const names = new Map<string, Promise<string | undefined>>();
  const nameOf = (sub: string) => {
    if (!names.has(sub)) names.set(sub, displayNameOf(deps, sub));
    return names.get(sub)!;
  };
  const rows = await Promise.all(
    requests.map(async (r) => {
      const [ownerName, commitments] = await Promise.all([nameOf(r.ownerSub), r.status === 'draft' ? 0 : commitmentCount(deps, r.id)]);
      return { ...adminView(r), ...(ownerName ? { ownerName } : {}), commitments };
    }),
  );
  return json(200, { requests: rows, recentDays: REQUESTS_LIMITS.recentDays });
}

function readReason(body: Raw): string {
  const raw = body.reason;
  const reason = typeof raw === 'string' ? raw.trim() : '';
  if (!reason) throw invalid({ reason: 'required' });
  if (reason.length > REQUESTS_LIMITS.reason) throw invalid({ reason: 'too_long' });
  if (/[\u0000-\u0008\u000b-\u001f\u007f]/.test(reason)) throw invalid({ reason: 'invalid' });
  return reason;
}

/**
 * Back to draft, with a reason the researcher sees (§3.6). The change and its audit entry are one transaction
 * (writeWithAudit). The admin's sub is only in the audit entry, never on the request.
 */
async function unpublish(deps: RequestsDeps, principal: Principal, id: string | undefined, body: Raw): Promise<Result> {
  const reason = readReason(body);
  if (!id || !ID.test(id)) throw notFound();
  const found = await getRequest(deps, id);
  if (!found) throw notFound();
  const r = await expireIfDue(deps, found);
  if (r.status !== 'published') throw wrongStatus(r.status, 'unpublished');

  const iso = now(deps);
  const moderation = { reason, at: iso };
  try {
    await deps.store.writeWithAudit(
      [
        {
          Update: {
            TableName: deps.table,
            Key: { pk: pkOf(r.id), sk: META_SK },
            UpdateExpression: 'SET #s = :draft, moderation = :m, updatedAt = :at, #v = #v + :one',
            ConditionExpression: '#s = :published AND #v = :version',
            ExpressionAttributeNames: { '#s': 'status', '#v': 'version' },
            ExpressionAttributeValues: { ':draft': 'draft', ':published': 'published', ':m': moderation, ':at': iso, ':one': 1, ':version': r.version },
          },
        },
      ],
      {
        actorSub: principal.sub,
        action: 'request.unpublish',
        target: pkOf(r.id),
        targetSub: r.ownerSub,
        before: { status: 'published' },
        after: { status: 'draft', reason },
      },
    );
  } catch (err) {
    if (isCancelled(err)) throw conflict();
    throw err;
  }
  count('event', 'requests.unpublished');
  return json(200, { request: adminView({ ...r, status: 'draft', moderation, updatedAt: iso, version: r.version + 1 }) });
}

// ------------------------------------------------------------ expiry sweep

export interface SweepResult {
  checked: number;
  expired: number;
  /** Ended requests whose responses were given their retention by this run (only with a ResponsesTable). */
  retained?: number;
  /**
   * Comparison stars of the requests still published (only with a fetcher): targets fetched, failed and removed,
   * targets deferred, and requests not reached because the sweep's time budget ran out (the next sweep goes on).
   */
  comparisons?: RefreshResult & { skipped: number };
}

/** Last in the sweep, after expiry and retention, and bounded by the sweep's budget counted from its start. */
async function sweepComparisons(deps: RequestsDeps, published: readonly StoredRequest[], deadline: number): Promise<SweepResult['comparisons']> {
  if (!deps.fetcher || !usableComparisonSources().includes('aavso-vsp')) return undefined;
  const total = { fetched: 0, failed: 0, removed: 0, deferred: 0, skipped: 0 };
  for (const r of published) {
    if (deadline - deps.clock() < 500) {
      total.skipped++;
      continue;
    }
    const one = await refreshStars(deps, r, deadline, true);
    if (!one) continue;
    total.fetched += one.fetched;
    total.failed += one.failed;
    total.removed += one.removed;
    total.deferred += one.deferred;
  }
  return total;
}

/**
 * The daily sweep (§9): every published request whose time has passed becomes expired. Then (request-responses.md
 * §8) every ended request whose close hook hasn't completed (no `retentionSetAt`: it failed, or a response was
 * created as it ended) has its responses' retention set now. Last, the comparison stars of the requests still
 * published are filled in and refreshed (photometry.md §2 decision 3), within `sweepBudgetMs` of the sweep's start.
 */
export async function sweepExpired(deps: RequestsDeps): Promise<SweepResult> {
  const deadline = deps.clock() + COMPARISON_LIMITS.sweepBudgetMs;
  const published = await withStatus(deps, 'published');
  let expired = 0;
  const still: StoredRequest[] = [];
  for (const r of published) {
    const current = await expireIfDue(deps, r);
    if (current.status === 'expired') expired++;
    else still.push(current);
  }
  const result: SweepResult = { checked: published.length, expired };
  if (deps.responsesTable) {
    let retained = 0;
    for (const status of ENDED_STATUSES) {
      for (const r of await withStatus(deps, status)) {
        if (r.retentionSetAt === undefined && (await retainResponses(deps, r, true))) retained++;
      }
    }
    result.retained = retained;
  }
  // Fills in what publishing and editing left (failures, deferred targets) and refreshes old sequences (§2 decision 3).
  const comparisons = await sweepComparisons(deps, still, deadline);
  if (comparisons) result.comparisons = comparisons;
  console.log(JSON.stringify({ event: 'requests-expiry-sweep', ...result }));
  return result;
}

/** The EventBridge schedule's event (`aws.events`, "Scheduled Event"); an HTTP API event never looks like it. */
export function isScheduledEvent(event: unknown): boolean {
  if (typeof event !== 'object' || event === null) return false;
  const e = event as Raw;
  return e.source === 'aws.events' && e['detail-type'] === 'Scheduled Event' && e.routeKey === undefined;
}

// ------------------------------------------------------------ routes

const REQUESTS_CREATE = 'requests:create';
const OBSERVER = 'observer';

type RouteBody = Omit<AuthedRoute, 'auth' | 'flag' | 'require'>;
const researcher = (r: RouteBody): AuthedRoute => ({ auth: REQUESTS_CREATE, flag: 'requests', ...r });
// Search, commitments and researcher details: the observer permission (§6, §9), a default grant that admins are
// excluded from.
const observer = (r: RouteBody): AuthedRoute => ({ auth: OBSERVER, flag: 'requests', ...r });
// /api/admin/* keeps the admin permission (the admin floor, authorization.md §6), on top of requests:moderate.
const moderator = (r: RouteBody): AuthedRoute => ({ auth: 'requests:moderate', require: 'admin', flag: 'requests', ...r });

export function requestsRoutes(deps: () => RequestsDeps): Routes {
  const big = REQUESTS_LIMITS.bodyChars;
  return {
    'GET /api/requests/mine': researcher({ handle: ({ principal }) => listMine(deps(), principal) }),
    'POST /api/requests': researcher({ maxBodyBytes: big, handle: ({ principal, body }) => detailed(() => create(deps(), principal, body)) }),
    // Both audiences; the permission is decided in getOne.
    'GET /api/requests/{id}': { auth: 'authenticated', flag: 'requests', handle: ({ principal, event }) => getOne(deps(), principal, pathId(event)) },
    'GET /api/requests/{id}/commitments': researcher({ handle: ({ principal, event }) => listCommitments(deps(), principal, pathId(event)) }),
    'GET /api/requests/search': observer({ handle: ({ principal, event }) => detailed(() => observerHandlers.search(deps(), principal, event.queryStringParameters)) }),
    'GET /api/requests/committed': observer({ handle: ({ principal }) => observerHandlers.committed(deps(), principal) }),
    'POST /api/requests/{id}/commitments': observer({
      handle: ({ principal, event, body }) => detailed(() => observerHandlers.commit(deps(), principal, pathId(event), body)),
    }),
    'PUT /api/requests/{id}/commitments': observer({
      handle: ({ principal, event, body }) => detailed(() => observerHandlers.change(deps(), principal, pathId(event), body)),
    }),
    'POST /api/requests/{id}/commitments/withdraw': observer({
      body: false,
      handle: ({ principal, event }) => detailed(() => observerHandlers.withdraw(deps(), principal, pathId(event))),
    }),
    'GET /api/requests/{id}/researcher': observer({ handle: ({ principal, event }) => observerHandlers.researcher(deps(), principal, pathId(event)) }),
    'PUT /api/requests/{id}': researcher({
      maxBodyBytes: big,
      handle: ({ principal, event, body }) => detailed(() => update(deps(), principal, pathId(event), body)),
    }),
    'DELETE /api/requests/{id}': researcher({ body: false, handle: ({ principal, event }) => detailed(() => remove(deps(), principal, pathId(event))) }),
    'POST /api/requests/{id}/publish': researcher({
      body: false,
      handle: ({ principal, event }) => detailed(() => transition(deps(), principal, pathId(event), 'publish')),
    }),
    'POST /api/requests/{id}/close': researcher({
      body: false,
      handle: ({ principal, event }) => detailed(() => transition(deps(), principal, pathId(event), 'close')),
    }),
    'POST /api/requests/{id}/cancel': researcher({
      body: false,
      handle: ({ principal, event }) => detailed(() => transition(deps(), principal, pathId(event), 'cancel')),
    }),
    'GET /api/admin/requests': moderator({ handle: () => listForModeration(deps()) }),
    'POST /api/admin/requests/{id}/unpublish': moderator({
      handle: ({ principal, event, body }) => detailed(() => unpublish(deps(), principal, pathId(event), body)),
    }),
  };
}

/** HTTP API events go to the routes; the daily schedule's event runs the expiry sweep. */
export function createHandler(deps: () => RequestsDeps): (event: APIGatewayProxyEventV2 | Raw) => Promise<Result | SweepResult> {
  const http = api(requestsRoutes(deps));
  return async (event) => (isScheduledEvent(event) ? sweepExpired(deps()) : http(event as APIGatewayProxyEventV2));
}

// ------------------------------------------------------------ wiring

let production: RequestsDeps | undefined;

function productionDeps(): RequestsDeps {
  production ??= {
    db: ddb,
    table: config.requestsTable,
    store: new AuthzStore({ db: ddb, table: config.authzTable }),
    clock: Date.now,
    newId: randomUUID,
    equipmentTable: config.equipmentTable,
    profileTable: config.profileTable,
    applicationsTable: config.applicationsTable,
    kms: kmsClient,
    dataKeyId: config.dataKeyId,
    responsesTable: config.responsesTable,
    // The only outbound call (AAVSO VSP); lib/comparison-stars.ts fixes its origin and bounds it.
    fetcher: (url, init) => fetch(url, init),
  };
  return production;
}

export const routes = requestsRoutes(productionDeps);
export const handler = createHandler(productionDeps);
