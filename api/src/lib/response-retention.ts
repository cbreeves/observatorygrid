// SPDX-License-Identifier: Apache-2.0
// Retention of responses' files (docs/design/request-responses.md §2 decision 5, §8): when a request leaves
// `published` (closed, cancelled, expired), each of its responses gets `retainUntil` (the end + 365 days) and
// `retainBucket` (that instant's month, `YYYY-MM`), the keys of ResponsesTable's sparse `by-retention` index, which
// the daily sweep (handlers/responses-sweep.ts) reads to warn 30 days before and to delete at the end.
//
// Upload reservations use the same index under the bucket `UPLOAD`: `retainUntil` is when an unfinished upload
// becomes stale (created + 8 days; S3 aborts incomplete multipart uploads after 7), so the sweep finds them without
// a Scan. A response item that has expired drops `retainBucket` and so leaves the index; `retainUntil` stays.
//
// Observers' quota items use it too, under the bucket `QUOTA` (T-124): `retainUntil` is when the sweep next
// recomputes the counters from the observer's file and upload items (created + 7 days, then every 7 days).
//
// Used by the requests function (its transitions and expiry), the responses API (a response created on an ended
// request) and the sweep. Nothing here logs an id beyond counts.
import { UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { queryAll, reqPk, RESP_PREFIX, type Raw, type Sender } from './response-files.ts';

const DAY_MS = 86_400_000;
/** Files are kept this long after the request ends (decision 5). */
export const RETENTION_DAYS = 365;
/** The researcher is warned this long before (§7). */
export const WARNING_DAYS = 30;
/** A reservation older than this is released by the sweep (§4). */
export const STALE_UPLOAD_DAYS = 8;
/** `retainBucket` of upload reservations. Never a month, so it never mixes with responses. */
export const UPLOAD_BUCKET = 'UPLOAD';

/** `retainBucket` of observers' quota items (T-124). */
export const QUOTA_BUCKET = 'QUOTA';
/** How often the sweep recomputes an observer's quota counters from their items (T-124). */
export const QUOTA_CHECK_DAYS = 7;

/** When an observer's quota item is next checked, as of `iso`. */
export function quotaCheckOf(iso: string): { retainUntil: string; retainBucket: string } {
  return { retainUntil: new Date(Date.parse(iso) + QUOTA_CHECK_DAYS * DAY_MS).toISOString(), retainBucket: QUOTA_BUCKET };
}

/** The request states after `published` that start the retention clock. */
export const ENDED_STATUSES = ['closed', 'cancelled', 'expired'] as const;

export interface EndedRequest {
  status: string;
  closedAt?: string;
  cancelledAt?: string;
  expiredAt?: string;
}

/** When the request ended (its close, cancel or expiry stamp), or undefined while it hasn't. */
export function endedAt(r: EndedRequest): string | undefined {
  const stamp = r.status === 'closed' ? r.closedAt : r.status === 'cancelled' ? r.cancelledAt : r.status === 'expired' ? r.expiredAt : undefined;
  return stamp && Number.isFinite(Date.parse(stamp)) ? stamp : undefined;
}

/** The retention attributes for a request that ended at `ended`. */
export function retentionOf(ended: string): { retainUntil: string; retainBucket: string } {
  const retainUntil = new Date(Date.parse(ended) + RETENTION_DAYS * DAY_MS).toISOString();
  return { retainUntil, retainBucket: retainUntil.slice(0, 7) };
}

/** The retention attributes of an upload reservation created at `createdAt`. */
export function uploadRetentionOf(createdAt: string): { retainUntil: string; retainBucket: string } {
  return { retainUntil: new Date(Date.parse(createdAt) + STALE_UPLOAD_DAYS * DAY_MS).toISOString(), retainBucket: UPLOAD_BUCKET };
}

/** `YYYY-MM` months from `from` to `to` (inclusive), oldest first. */
export function monthsBetween(from: number, to: number): string[] {
  const out: string[] = [];
  const d = new Date(from);
  let y = d.getUTCFullYear();
  let m = d.getUTCMonth();
  const end = new Date(to);
  while (y < end.getUTCFullYear() || (y === end.getUTCFullYear() && m <= end.getUTCMonth())) {
    out.push(`${y}-${String(m + 1).padStart(2, '0')}`);
    if (++m === 12) {
      m = 0;
      y++;
    }
  }
  return out;
}

const isNamed = (err: unknown, ...names: string[]) => err instanceof Error && names.includes(err.name);

/** Sets the retention of one response item unless it already has one. True when this call set it. */
export async function setRetention(db: Sender, table: string, key: { pk: unknown; sk: unknown }, ended: string): Promise<boolean> {
  const { retainUntil, retainBucket } = retentionOf(ended);
  try {
    await db.send(
      new UpdateCommand({
        TableName: table,
        Key: { pk: key.pk, sk: key.sk },
        UpdateExpression: 'SET retainUntil = :until, retainBucket = :bucket',
        ConditionExpression: 'attribute_exists(pk) AND attribute_not_exists(retainUntil)',
        ExpressionAttributeValues: { ':until': retainUntil, ':bucket': retainBucket },
      }),
    );
    return true;
  } catch (err) {
    if (isNamed(err, 'ConditionalCheckFailedException')) return false;
    throw err;
  }
}

/**
 * The close hook (§8): every response of the request that has no retention yet gets it, from `ended`. Idempotent:
 * responses that already have one keep it. Reads only the keys and `retainUntil`. Returns how many it set.
 */
export async function setResponsesRetention(db: Sender, table: string, requestId: string, ended: string): Promise<number> {
  const items: Raw[] = await queryAll(db, {
    TableName: table,
    KeyConditionExpression: 'pk = :pk AND begins_with(sk, :p)',
    ExpressionAttributeValues: { ':pk': reqPk(requestId), ':p': RESP_PREFIX },
    ProjectionExpression: 'pk, sk, retainUntil',
    Select: 'SPECIFIC_ATTRIBUTES',
    ConsistentRead: true,
  });
  let set = 0;
  for (const item of items) {
    if (item.retainUntil !== undefined) continue;
    if (await setRetention(db, table, item as { pk: unknown; sk: unknown }, ended)) set++;
  }
  return set;
}
