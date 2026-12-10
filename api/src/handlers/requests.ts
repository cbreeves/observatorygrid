// SPDX-License-Identifier: Apache-2.0
// Science requests (docs/design/science-requests.md §3.6, §8, §9): researchers create, edit, publish, close and
// cancel their requests; admins list and unpublish them; published requests expire on their own, on read and in a
// daily sweep (the same function, invoked by an EventBridge schedule). Every route is behind the `requests` flag.
//
// RequestsTable, pk REQ#<id>:
//   META               the request: ownerSub, status, data (the validated RequestInput), version, timestamps
//                      (createdAt, updatedAt, publishedAt, closedAt, cancelledAt, expiredAt), changedAt (the last
//                      confirmed change to a published request's targets, time, constraints, location or
//                      requirements) and moderation ({ reason, at }: the last unpublish, shown to the researcher).
//   COMMIT#<observer>  commitments (T-064). This module only marks them `needs-recheck` and deletes them.
// Indexes: by-status (status, publishedAt), by-owner (ownerSub, updatedAt), by-observer (observerSub, committedAt).
//
// The owner is checked in code: another researcher's request answers 404, exactly like a missing one.
import { randomUUID } from 'node:crypto';
import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import { DeleteCommand, GetCommand, PutCommand, QueryCommand, UpdateCommand, type QueryCommandInput } from '@aws-sdk/lib-dynamodb';
import { isCancelled } from '../lib/applications.ts';
import { AuthzStore, type DocClient } from '../lib/authz.ts';
import { config } from '../lib/config.ts';
import { HttpError, json, type Result } from '../lib/http.ts';
import { api, type AuthedRoute, type Principal, type Routes } from '../lib/middleware.ts';
import { ddb } from '../lib/sessions.ts';
import { count } from '../lib/usage.ts';
import { soonestStart, validateRequest, type FieldErrors, type RequestInput, type RequestStatus } from '../../../shared/requests/index.ts';

export interface RequestsDeps {
  db: DocClient;
  table: string;
  /** Unpublishing is audited like every admin change (authorization.md §5). */
  store: Pick<AuthzStore, 'writeWithAudit'>;
  /** Milliseconds; Date.now in production. */
  clock: () => number;
  newId: () => string;
}

export const REQUESTS_LIMITS = {
  /** Active (draft and published) requests per researcher (§3.6). */
  active: 20,
  /** Characters in an unpublish reason. */
  reason: 500,
  /** How far back the admin list shows requests that are no longer published. */
  recentDays: 30,
  /** A full request (50 targets with notes and links, a 500-point path) is well above the default 8 KiB. */
  bodyChars: 256 * 1024,
} as const;

/** The parts of a published request whose change asks for confirmation and marks commitments for a re-check (§3.6). */
export const MATERIAL_FIELDS = ['targets', 'time', 'constraints', 'location', 'requirements'] as const;

export const INDEXES = { status: 'by-status', owner: 'by-owner', observer: 'by-observer' } as const;
export const META_SK = 'META';
export const COMMIT_PREFIX = 'COMMIT#';
export const pkOf = (id: string) => `REQ#${id}`;

const DAY_MS = 86_400_000;
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

type Raw = Record<string, unknown>;

export interface StoredRequest {
  pk: string;
  sk: typeof META_SK;
  id: string;
  ownerSub: string;
  status: RequestStatus;
  data: RequestInput;
  version: number;
  createdAt: string;
  updatedAt: string;
  publishedAt?: string;
  closedAt?: string;
  cancelledAt?: string;
  expiredAt?: string;
  changedAt?: string;
  moderation?: { reason: string; at: string };
}

// ------------------------------------------------------------ errors

/** An HttpError whose response carries extra fields (field errors, what changed). */
class DetailedError extends HttpError {
  readonly detail: Raw;
  constructor(status: number, code: string, message: string, detail: Raw) {
    super(status, code, message);
    this.detail = detail;
  }
}

const invalid = (errors: FieldErrors) => new DetailedError(400, 'invalid', 'Some fields need attention.', { fields: errors });
const notFound = () => new HttpError(404, 'not_found', 'No such request.');
const conflict = () => new HttpError(409, 'conflict', 'This request changed meanwhile. Reload it and try again.');
const wrongStatus = (status: RequestStatus, action: string) =>
  new DetailedError(409, 'wrong_status', `A ${status} request cannot be ${action}.`, { status });

// ------------------------------------------------------------ reads

const now = (deps: RequestsDeps) => new Date(deps.clock()).toISOString();

/** Removes undefined values (the document client refuses them). */
const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** Whether the request's time has passed: every window, the campaign's last night or the asap deadline (§3.6). */
export function isPastDue(r: Pick<StoredRequest, 'data' | 'publishedAt'>, at: number): boolean {
  return soonestStart({ time: r.data.time, publishedAt: r.publishedAt }, at) === Infinity;
}

const isActive = (r: StoredRequest, at: number) => r.status === 'draft' || (r.status === 'published' && !isPastDue(r, at));

async function getRequest(deps: RequestsDeps, id: string): Promise<StoredRequest | undefined> {
  const out = (await deps.db.send(
    new GetCommand({ TableName: deps.table, Key: { pk: pkOf(id), sk: META_SK }, ConsistentRead: true }),
  )) as { Item?: Raw };
  return out.Item ? (out.Item as unknown as StoredRequest) : undefined;
}

async function queryAll(deps: RequestsDeps, input: Omit<QueryCommandInput, 'TableName' | 'ExclusiveStartKey'>): Promise<Raw[]> {
  const items: Raw[] = [];
  let start: Raw | undefined;
  do {
    const page = (await deps.db.send(new QueryCommand({ ...input, TableName: deps.table, ExclusiveStartKey: start }))) as {
      Items?: Raw[];
      LastEvaluatedKey?: Raw;
    };
    items.push(...(page.Items ?? []));
    start = page.LastEvaluatedKey;
  } while (start);
  return items;
}

const metaOnly = (items: Raw[]) => items.filter((i) => i.sk === META_SK) as unknown as StoredRequest[];

/** A researcher's requests (by-owner), newest change first. The index is eventually consistent. */
async function ownedBy(deps: RequestsDeps, sub: string): Promise<StoredRequest[]> {
  return metaOnly(
    await queryAll(deps, {
      IndexName: INDEXES.owner,
      KeyConditionExpression: '#o = :sub',
      ExpressionAttributeNames: { '#o': 'ownerSub' },
      ExpressionAttributeValues: { ':sub': sub },
      ScanIndexForward: false,
    }),
  );
}

/** Requests with `status` (by-status), optionally only those published since `since`. */
async function withStatus(deps: RequestsDeps, status: RequestStatus, since?: string): Promise<StoredRequest[]> {
  return metaOnly(
    await queryAll(deps, {
      IndexName: INDEXES.status,
      KeyConditionExpression: since ? '#s = :s AND #p >= :since' : '#s = :s',
      ExpressionAttributeNames: since ? { '#s': 'status', '#p': 'publishedAt' } : { '#s': 'status' },
      ExpressionAttributeValues: since ? { ':s': status, ':since': since } : { ':s': status },
      ScanIndexForward: false,
    }),
  );
}

/**
 * Marks a published request whose time has passed as expired (§9: expiry on read), and returns it as it now is.
 * Conditional on it still being published, so the sweep and a read can race safely.
 */
async function expireIfDue(deps: RequestsDeps, r: StoredRequest): Promise<StoredRequest> {
  const at = deps.clock();
  if (r.status !== 'published' || !isPastDue(r, at)) return r;
  const iso = new Date(at).toISOString();
  try {
    await deps.db.send(
      new UpdateCommand({
        TableName: deps.table,
        Key: { pk: pkOf(r.id), sk: META_SK },
        UpdateExpression: 'SET #s = :expired, expiredAt = :at, updatedAt = :at, #v = #v + :one',
        ConditionExpression: '#s = :published',
        ExpressionAttributeNames: { '#s': 'status', '#v': 'version' },
        ExpressionAttributeValues: { ':expired': 'expired', ':published': 'published', ':at': iso, ':one': 1 },
      }),
    );
  } catch (err) {
    if (!isCancelled(err)) throw err;
    // Changed meanwhile (expired by the sweep, closed, unpublished): read what it is now.
    return (await getRequest(deps, r.id)) ?? r;
  }
  count('event', 'requests.expired');
  return { ...r, status: 'expired', expiredAt: iso, updatedAt: iso, version: r.version + 1 };
}

/** The caller's own request, expired if due; anyone else's, or a malformed id, is 404. */
async function loadOwned(deps: RequestsDeps, principal: Principal, id: string | undefined): Promise<StoredRequest> {
  if (!id || !ID.test(id)) throw notFound();
  const r = await getRequest(deps, id);
  if (!r || r.ownerSub !== principal.sub) throw notFound();
  return expireIfDue(deps, r);
}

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
  return json(200, {
    requests: mine.map(ownerView),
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

async function getOne(deps: RequestsDeps, principal: Principal, id: string | undefined): Promise<Result> {
  return json(200, { request: ownerView(await loadOwned(deps, principal, id)) });
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Commitments to the request that stand as `committed` become `needs-recheck` ("request changed: please re-check",
 * §3.6). Each is conditional, so a commitment withdrawn meanwhile is left alone. Returns how many were marked.
 */
async function markRecheck(deps: RequestsDeps, id: string, iso: string): Promise<number> {
  const commitments = await queryAll(deps, {
    KeyConditionExpression: 'pk = :pk AND begins_with(sk, :c)',
    ExpressionAttributeValues: { ':pk': pkOf(id), ':c': COMMIT_PREFIX },
    ConsistentRead: true,
  });
  let marked = 0;
  for (const c of commitments) {
    if (c.status !== 'committed') continue;
    try {
      await deps.db.send(
        new UpdateCommand({
          TableName: deps.table,
          Key: { pk: c.pk, sk: c.sk },
          UpdateExpression: 'SET #s = :recheck, recheckSince = :at',
          ConditionExpression: '#s = :committed',
          ExpressionAttributeNames: { '#s': 'status' },
          ExpressionAttributeValues: { ':recheck': 'needs-recheck', ':committed': 'committed', ':at': iso },
        }),
      );
      marked++;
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
  const recheck = changed.length ? await markRecheck(deps, r.id, iso) : 0;
  const next: StoredRequest = { ...r, data, updatedAt: iso, version: r.version + 1, ...(changed.length ? { changedAt: iso } : {}) };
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

async function remove(deps: RequestsDeps, principal: Principal, id: string | undefined): Promise<Result> {
  const r = await loadOwned(deps, principal, id);
  if (r.status !== 'draft') throw wrongStatus(r.status, 'deleted (only drafts can be)');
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
  return json(200, { requests: requests.map(adminView), recentDays: REQUESTS_LIMITS.recentDays });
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
}

/** The daily sweep (§9): every published request whose time has passed becomes expired. */
export async function sweepExpired(deps: RequestsDeps): Promise<SweepResult> {
  const published = await withStatus(deps, 'published');
  let expired = 0;
  for (const r of published) {
    if ((await expireIfDue(deps, r)).status === 'expired') expired++;
  }
  console.log(JSON.stringify({ event: 'requests-expiry-sweep', checked: published.length, expired }));
  return { checked: published.length, expired };
}

/** The EventBridge schedule's event (`aws.events`, "Scheduled Event"); an HTTP API event never looks like it. */
export function isScheduledEvent(event: unknown): boolean {
  if (typeof event !== 'object' || event === null) return false;
  const e = event as Raw;
  return e.source === 'aws.events' && e['detail-type'] === 'Scheduled Event' && e.routeKey === undefined;
}

// ------------------------------------------------------------ routes

async function detailed(fn: () => Promise<Result>): Promise<Result> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof DetailedError) return json(err.status, { error: err.code, message: err.message, ...err.detail });
    throw err;
  }
}

const pathId = (event: { pathParameters?: Record<string, string | undefined> }) => event.pathParameters?.id;

type RouteBody = Omit<AuthedRoute, 'auth' | 'flag' | 'require'>;
const researcher = (r: RouteBody): AuthedRoute => ({ auth: 'requests:create', flag: 'requests', ...r });
// /api/admin/* keeps the admin permission (the admin floor, authorization.md §6), on top of requests:moderate.
const moderator = (r: RouteBody): AuthedRoute => ({ auth: 'requests:moderate', require: 'admin', flag: 'requests', ...r });

export function requestsRoutes(deps: () => RequestsDeps): Routes {
  const big = REQUESTS_LIMITS.bodyChars;
  return {
    'GET /api/requests/mine': researcher({ handle: ({ principal }) => listMine(deps(), principal) }),
    'POST /api/requests': researcher({ maxBodyBytes: big, handle: ({ principal, body }) => detailed(() => create(deps(), principal, body)) }),
    'GET /api/requests/{id}': researcher({ handle: ({ principal, event }) => getOne(deps(), principal, pathId(event)) }),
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
  };
  return production;
}

export const routes = requestsRoutes(productionDeps);
export const handler = createHandler(productionDeps);
