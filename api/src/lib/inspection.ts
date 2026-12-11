// SPDX-License-Identifier: Apache-2.0
// Inspection (docs/design/request-responses.md §6): run on arrival by the observations bucket's S3 event for each
// object created under responses/ (handlers/observation-inspect.ts), and again for one file when its observer asks
// ("Check again", handlers/responses.ts). For each object it:
//   1. parses the key `responses/<requestId>/<responseId>/<category>/<group>/<fileId>-<name>` (anything else, such
//      as the archive the analysis writes, is ignored), and ignores `ObjectCreated:Copy` events: the archive task's
//      in-place copy to Glacier IR (T-083) is not a new upload;
//   2. reads the response, and stops when it is past inspection (archived, removed, files expired: nothing is
//      read); finds the file item, or the upload reservation when the browser hasn't called complete yet (the object can
//      arrive first); neither means the upload was aborted or the file deleted, and nothing is read;
//   3. reads only byte ranges (shared/responses inspectFile: FITS header blocks, XISF header ≤ 1 MB, SER and ADV
//      headers, magic bytes of raw and AVI files, the zip tail ≤ 8 MB), never the whole file, and decompresses
//      nothing;
//   4. computes the warnings against the request and the response's night (checkFile);
//   5. stores `inspection`, `warnings` and `inspectedAt` with one UpdateItem, conditional on the item still being
//      that object's. If the upload completes meanwhile the write moves to the new file item; the API's completion
//      carries a result written on the upload and refuses to drop one it didn't read (handlers/responses.ts).
// Idempotent: a retried or duplicated event, or a second check, writes the same result again. A deleted object ends quietly.
// Only coordinates' and names' presence is ever stored (decision 3), and the log names nothing but the response id
// and the outcome: no key, file name, group or header value.
import { GetObjectCommand } from '@aws-sdk/client-s3';
import { GetCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { itemsWithPrefix, fileSk, reqPk, respSk, uploadPrefix, type Raw, type Sender } from './response-files.ts';
import {
  checkFile, extensionOf, formatOf, inspectFile, type FileCategory, type Inspection, type RangeReader, type ResponseNight,
  type ResponseStatus,
} from '../../../shared/responses/index.ts';
import type { ScienceRequest } from '../../../shared/requests/types.ts';

/** The part of an S3 event notification this function reads. */
export interface S3EventLike {
  Records?: unknown[];
}

export interface InspectDeps {
  db: Sender;
  s3: Sender;
  tables: { responses: string; requests: string };
  bucket: string;
  /** Milliseconds; Date.now in production. */
  clock: () => number;
}

export type Outcome =
  /** Stored on the file item. */
  | 'inspected'
  /** Stored on the upload reservation (completion pending). */
  | 'inspected-upload'
  /** No file or upload holds this object (aborted, deleted, or replaced): nothing read. */
  | 'orphan'
  /** The object was deleted before or while it was read. */
  | 'gone'
  /** Not a response file's key, or another bucket. */
  | 'ignored'
  /** An `ObjectCreated:Copy` event (the archive's in-place copy to Glacier IR): nothing read. */
  | 'copy'
  /** The response is archived, removed or its files expired: nothing read. */
  | 'past-inspection';

export interface InspectResult {
  received: number;
  outcomes: Partial<Record<Outcome, number>>;
}

/** Bytes one inspection may read in total: the zip tail (8 MiB) and headers fit well within it. */
export const MAX_READ_BYTES = 16 * 1024 * 1024;
/** Response statuses whose files are not inspected any more: archived (T-083), removed, files expired. */
export const PAST_INSPECTION: readonly ResponseStatus[] = ['archived', 'removed', 'files-expired'];
/** How often the write is retried when the item changes under it (an upload completing). */
const WRITE_ATTEMPTS = 3;

const SEGMENT = '[A-Za-z0-9_-]{1,64}';
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const FILE_KEY = new RegExp(`^responses/(${SEGMENT})/(${SEGMENT})/[a-z-]{1,20}/[^/]+(?:/[^/]+)?/(${UUID})-[^/]+$`);

export interface FileKey {
  requestId: string;
  responseKey: string;
  fileId: string;
  s3Key: string;
}

/** The ids in an S3 event's object key (URL-encoded, spaces as `+`), or undefined when it isn't a response file. */
export function parseObjectKey(raw: unknown): FileKey | undefined {
  if (typeof raw !== 'string' || raw.length > 2048) return undefined;
  let s3Key: string;
  try {
    s3Key = decodeURIComponent(raw.replace(/\+/g, ' '));
  } catch {
    return undefined;
  }
  const m = FILE_KEY.exec(s3Key);
  return m ? { requestId: m[1]!, responseKey: m[2]!, fileId: m[3]!, s3Key } : undefined;
}

const isNamed = (err: unknown, ...names: string[]) => err instanceof Error && names.includes(err.name);

class ReadLimit extends Error {
  constructor() {
    super('read limit');
    this.name = 'ReadLimit';
  }
}

/** Ranged GetObject reads of one object, at most MAX_READ_BYTES in all. */
export function objectReader(deps: Pick<InspectDeps, 's3' | 'bucket'>, key: string): RangeReader {
  let total = 0;
  return async (offset, length) => {
    if (length <= 0) return new Uint8Array(0);
    total += length;
    if (total > MAX_READ_BYTES) throw new ReadLimit();
    const out = (await deps.s3.send(
      new GetObjectCommand({ Bucket: deps.bucket, Key: key, Range: `bytes=${offset}-${offset + length - 1}` }),
    )) as { Body?: { transformToByteArray(): Promise<Uint8Array> } };
    return out.Body ? new Uint8Array(await out.Body.transformToByteArray()) : new Uint8Array(0);
  };
}

async function getItem(deps: InspectDeps, table: string, key: Raw): Promise<Raw | undefined> {
  const out = (await deps.db.send(new GetCommand({ TableName: table, Key: key, ConsistentRead: true }))) as { Item?: Raw };
  return out.Item;
}

/** The file item holding this object, else the upload reservation that will become it. */
async function locate(deps: InspectDeps, k: FileKey): Promise<{ item: Raw; kind: 'file' | 'upload' } | undefined> {
  const file = await getItem(deps, deps.tables.responses, { pk: reqPk(k.requestId), sk: fileSk(k.responseKey, k.fileId) });
  if (file && file.s3Key === k.s3Key) return { item: file, kind: 'file' };
  const uploads = await itemsWithPrefix({ db: deps.db, table: deps.tables.responses }, k.requestId, uploadPrefix(k.responseKey));
  const upload = uploads.find((u) => u.fileId === k.fileId && u.s3Key === k.s3Key);
  return upload ? { item: upload, kind: 'upload' } : undefined;
}

/** Stores the result on the item if it still holds this object. False when it doesn't (moved on or gone). */
async function store(deps: InspectDeps, item: Raw, s3Key: string, values: { inspection: Inspection; warnings: unknown[] }): Promise<boolean> {
  try {
    await deps.db.send(
      new UpdateCommand({
        TableName: deps.tables.responses,
        Key: { pk: item.pk, sk: item.sk },
        UpdateExpression: 'SET inspection = :i, warnings = :w, inspectedAt = :at',
        ConditionExpression: 'attribute_exists(pk) AND s3Key = :key',
        // Removes undefined values (the document client refuses them).
        ExpressionAttributeValues: JSON.parse(
          JSON.stringify({ ':i': values.inspection, ':w': values.warnings, ':at': new Date(deps.clock()).toISOString(), ':key': s3Key }),
        ) as Raw,
      }),
    );
    return true;
  } catch (err) {
    if (isNamed(err, 'ConditionalCheckFailedException')) return false;
    throw err;
  }
}

/** Warnings against the request and the response's night; none when the request is missing. */
async function warningsFor(deps: InspectDeps, k: FileKey, response: Raw, item: Raw, inspection: Inspection): Promise<unknown[]> {
  const request = await getItem(deps, deps.tables.requests, { pk: reqPk(k.requestId), sk: 'META' });
  const data = request?.data as Pick<ScienceRequest, 'time' | 'requirements'> | undefined;
  if (!data?.time || !Array.isArray(data.requirements)) return [];
  const region = response.siteRegion as { lon?: number } | undefined;
  return checkFile(
    { category: item.category as FileCategory, inspection },
    { request: data, night: response.night as ResponseNight, lonDeg: typeof region?.lon === 'number' ? region.lon : undefined },
  );
}

/** Copy events: the archive task's in-place copy (S3 names it `ObjectCreated:Copy`; `s3:` accepted too). */
const COPY_EVENT = /^(?:s3:)?ObjectCreated:Copy$/;

/** One S3 event record. Throws only on an AWS error worth retrying (the event is then retried by Lambda). */
export async function inspectRecord(deps: InspectDeps, record: unknown): Promise<{ outcome: Outcome; responseId?: string }> {
  const r = record as { eventName?: unknown; s3?: { bucket?: { name?: unknown }; object?: { key?: unknown; size?: unknown } } } | null;
  const s3 = r?.s3;
  if (s3?.bucket?.name !== deps.bucket) return { outcome: 'ignored' };
  const k = parseObjectKey(s3.object?.key);
  if (!k) return { outcome: 'ignored' };
  if (typeof r?.eventName === 'string' && COPY_EVENT.test(r.eventName)) {
    return { outcome: 'copy', responseId: `${k.requestId}.${k.responseKey}` };
  }
  return inspectObject(deps, k, typeof s3.object?.size === 'number' ? s3.object.size : undefined);
}

/**
 * Inspects one response file's object and stores the result (steps 2–5 above). `size` is the object's size when
 * the caller knows it (the S3 event), else the item's. Throws only on an AWS error worth retrying.
 */
export async function inspectObject(deps: InspectDeps, k: FileKey, size?: number): Promise<{ outcome: Outcome; responseId: string }> {
  const responseId = `${k.requestId}.${k.responseKey}`;
  const response = await getItem(deps, deps.tables.responses, { pk: reqPk(k.requestId), sk: respSk(k.responseKey) });
  if (!response) return { outcome: 'orphan', responseId };
  if (PAST_INSPECTION.includes(response.status as ResponseStatus)) return { outcome: 'past-inspection', responseId };

  let found = await locate(deps, k);
  if (!found) return { outcome: 'orphan', responseId };
  const extension = extensionOf(String(found.item.name ?? ''));
  if (!extension) return { outcome: 'orphan', responseId };
  const bytes = size ?? Number(found.item.bytes);

  let inspection: Inspection;
  try {
    inspection = await inspectFile(objectReader(deps, k.s3Key), bytes, extension);
  } catch (err) {
    if (isNamed(err, 'NoSuchKey', 'NotFound')) return { outcome: 'gone', responseId };
    if (err instanceof ReadLimit) {
      inspection = { status: 'error', format: formatOf(extension), code: 'read-limit', message: 'The header is too large to check.' };
    } else if (isNamed(err, 'InvalidRange')) {
      // The object is shorter than its size said: treated like a truncated file.
      inspection = { status: 'error', format: formatOf(extension), code: 'truncated', message: 'The file is shorter than expected.' };
    } else {
      throw err;
    }
  }
  const warnings = await warningsFor(deps, k, response, found.item, inspection);

  for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt++) {
    if (await store(deps, found.item, k.s3Key, { inspection, warnings })) {
      return { outcome: found.kind === 'file' ? 'inspected' : 'inspected-upload', responseId };
    }
    // The upload completed (the item is now a file), or the file was deleted.
    const next = await locate(deps, k);
    if (!next) return { outcome: 'orphan', responseId };
    found = next;
  }
  throw new Error('inspection: the item kept changing');
}

export async function inspect(deps: InspectDeps, event: S3EventLike): Promise<InspectResult> {
  const records = Array.isArray(event?.Records) ? event.Records : [];
  const outcomes: Partial<Record<Outcome, number>> = {};
  for (const record of records) {
    const { outcome, responseId } = await inspectRecord(deps, record);
    outcomes[outcome] = (outcomes[outcome] ?? 0) + 1;
    console.log(JSON.stringify({ event: 'observation-inspect', outcome, ...(responseId ? { responseId } : {}) }));
  }
  return { received: records.length, outcomes };
}
