// SPDX-License-Identifier: Apache-2.0
// RequestsTable access shared by the requests function's researcher, moderation and observer routes
// (docs/design/science-requests.md §9): dependencies, keys, the stored request, errors, reads and expiry on read.
// See api/src/handlers/requests.ts for the item layout.
import { GetCommand, QueryCommand, UpdateCommand, type QueryCommandInput } from '@aws-sdk/lib-dynamodb';
import { isCancelled } from './applications.ts';
import type { AuthzStore, DocClient } from './authz.ts';
import { HttpError, json, type Result } from './http.ts';
import type { KmsSender } from './kms.ts';
import type { Fetcher } from './comparison-stars.ts';
import type { Principal } from './middleware.ts';
import { count } from './usage.ts';
import { endedAt, setResponsesRetention } from './response-retention.ts';
import type { Sender } from './response-files.ts';
import { soonestStart, type FieldErrors, type RequestInput, type RequestStatus } from '../../../shared/requests/index.ts';

export interface RequestsDeps {
  db: DocClient;
  table: string;
  /** Unpublishing is audited like every admin change (authorization.md §5). */
  store: Pick<AuthzStore, 'writeWithAudit'>;
  /** Milliseconds; Date.now in production. */
  clock: () => number;
  newId: () => string;
  /** Observers' equipment (read-only): search and commitments evaluate the caller's own trains and sites. */
  equipmentTable: string;
  /** Display names (read-only): the observer's on a commitment, a matched request's researcher in search. */
  profileTable: string;
  /** Researcher applications (read-only): the 👁 fields of the owner's approved one (§7). */
  applicationsTable: string;
  /** Decrypts the caller's own site locations (context { purpose: site-location, sub }). */
  kms: KmsSender;
  dataKeyId: string;
  /**
   * ResponsesTable: when a request leaves `published`, its responses get their retention (request-responses.md §8,
   * lib/response-retention.ts). Unset in tests that don't exercise it.
   */
  responsesTable?: string;
  /**
   * The outbound call to AAVSO VSP for comparison stars (lib/comparison-stars.ts; photometry.md §2 decision 3):
   * `fetch` in production. Unset, nothing is fetched (tests that don't exercise it never reach the network).
   */
  fetcher?: Fetcher;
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

export const DAY_MS = 86_400_000;
export const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export type Raw = Record<string, unknown>;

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
  /** When its responses were given their retention (§8); the daily sweep retries requests without it. */
  retentionSetAt?: string;
}

// ------------------------------------------------------------ errors

/** An HttpError whose response carries extra fields (field errors, what changed). */
export class DetailedError extends HttpError {
  readonly detail: Raw;
  constructor(status: number, code: string, message: string, detail: Raw) {
    super(status, code, message);
    this.detail = detail;
  }
}

export const invalid = (errors: FieldErrors) => new DetailedError(400, 'invalid', 'Some fields need attention.', { fields: errors });
export const notFound = () => new HttpError(404, 'not_found', 'No such request.');
export const conflict = () => new HttpError(409, 'conflict', 'This request changed meanwhile. Reload it and try again.');
export const wrongStatus = (status: RequestStatus, action: string) =>
  new DetailedError(409, 'wrong_status', `A ${status} request cannot be ${action}.`, { status });

// ------------------------------------------------------------ reads

export const now = (deps: RequestsDeps) => new Date(deps.clock()).toISOString();

/** Removes undefined values (the document client refuses them). */
export const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** Whether the request's time has passed: every window, the campaign's last night or the asap deadline (§3.6). */
export function isPastDue(r: Pick<StoredRequest, 'data' | 'publishedAt'>, at: number): boolean {
  return soonestStart({ time: r.data.time, publishedAt: r.publishedAt }, at) === Infinity;
}

export const isActive = (r: StoredRequest, at: number) => r.status === 'draft' || (r.status === 'published' && !isPastDue(r, at));

export async function getRequest(deps: RequestsDeps, id: string): Promise<StoredRequest | undefined> {
  const out = (await deps.db.send(
    new GetCommand({ TableName: deps.table, Key: { pk: pkOf(id), sk: META_SK }, ConsistentRead: true }),
  )) as { Item?: Raw };
  return out.Item ? (out.Item as unknown as StoredRequest) : undefined;
}

export async function queryAll(deps: RequestsDeps, input: Omit<QueryCommandInput, 'TableName' | 'ExclusiveStartKey'>): Promise<Raw[]> {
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

export const metaOnly = (items: Raw[]) => items.filter((i) => i.sk === META_SK) as unknown as StoredRequest[];

/** A researcher's requests (by-owner), newest change first. The index is eventually consistent. */
export async function ownedBy(deps: RequestsDeps, sub: string): Promise<StoredRequest[]> {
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
export async function withStatus(deps: RequestsDeps, status: RequestStatus, since?: string): Promise<StoredRequest[]> {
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
export async function expireIfDue(deps: RequestsDeps, r: StoredRequest): Promise<StoredRequest> {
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
  const expired: StoredRequest = { ...r, status: 'expired', expiredAt: iso, updatedAt: iso, version: r.version + 1 };
  await retainResponses(deps, expired, false);
  return expired;
}

/**
 * The close hook (request-responses.md §8): the ended request's responses get `retainUntil`, then the request is
 * stamped `retentionSetAt`. A failure is logged (no id) and left to the daily sweep, which retries every ended
 * request without the stamp, so closing or reading a request never fails because of it. `strict` (the sweep)
 * rethrows instead.
 */
export async function retainResponses(deps: RequestsDeps, r: StoredRequest, strict: boolean): Promise<boolean> {
  const ended = endedAt(r);
  if (!deps.responsesTable || !ended) return false;
  try {
    await setResponsesRetention(deps.db as unknown as Sender, deps.responsesTable, r.id, ended);
    // Not conditional on the version: the stamp only says the hook ran, whatever else changed.
    await deps.db.send(
      new UpdateCommand({
        TableName: deps.table,
        Key: { pk: pkOf(r.id), sk: META_SK },
        UpdateExpression: 'SET retentionSetAt = :at',
        ConditionExpression: 'attribute_exists(pk)',
        ExpressionAttributeValues: { ':at': new Date(deps.clock()).toISOString() },
      }),
    );
    return true;
  } catch (err) {
    if (strict) throw err;
    console.error(JSON.stringify({ event: 'requests-retention-hook-failed', error: err instanceof Error ? err.name : 'unknown' }));
    return false;
  }
}

/** The caller's own request, expired if due; anyone else's, or a malformed id, is 404. */
export async function loadOwned(deps: RequestsDeps, principal: Principal, id: string | undefined): Promise<StoredRequest> {
  if (!id || !ID.test(id)) throw notFound();
  const r = await getRequest(deps, id);
  if (!r || r.ownerSub !== principal.sub) throw notFound();
  return expireIfDue(deps, r);
}

/** Errors with extra fields keep them in the body. */
export async function detailed(fn: () => Promise<Result>): Promise<Result> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof DetailedError) return json(err.status, { error: err.code, message: err.message, ...err.detail });
    throw err;
  }
}

export const pathId = (event: { pathParameters?: Record<string, string | undefined> }) => event.pathParameters?.id;
