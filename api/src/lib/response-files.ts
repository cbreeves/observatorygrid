// SPDX-License-Identifier: Apache-2.0
// ResponsesTable keys and the deletion of a response's objects and items (docs/design/request-responses.md §4, §8),
// shared by the responses API (file delete, mode switch, response delete, moderation) and account erasure.
//
// ResponsesTable, pk REQ#<requestId>:
//   RESP#<key>                 the response (key: its own id; the API's id is `<requestId>.<key>`): observerSub,
//                              observerName, night, trainSummary, siteRegion, mode, license, note, externalLinks,
//                              status, receivedAt, removal, timestamps, and counters: bytes and fileCount (completed
//                              files), reservedBytes and uploads (reservations in progress), usedBytes (both).
//   FILE#<key>#<fileId>        a completed file: category, group, master, name, bytes, s3Key, uploadedAt, inspection.
//   UPLOAD#<key>#<uploadId>    a reservation in progress: the file it will become, its declared bytes, the kind
//                              (put | multipart) and S3's upload id.
//   CMT#<key>#<ts>#<id>        comments (T-073).
//   ANALYSIS#<key>#<fileId>#<unit>#<n>   frame-analysis rows (T-082, docs/design/frame-analysis.md §3), written by the
//                              analyze task: the row as JSON (`row`), rowStatus, frameType, and `final` on a unit's
//                              last row; unit 0 is a file, unit N + 1 a zip's Nth entry. The response item carries
//                              the analysis's progress, summary (JSON), timestamps, runs and execution name.
// pk OBS#<sub>, sk QUOTA: the observer's usedBytes (stored and reserved), storedBytes and reservedBytes.
//
// After the analysis, the archive task (T-083, docs/design/frame-analysis.md §4) replaces a frames-mode response's
// files with one Glacier IR object, `archive.tar` under the response's prefix (the file items stay, with `archive`
// pointing at their member, and their s3Key no longer exists); a zip-mode response keeps its zip at the file's key
// with the analysis files and manifest beside it. Deleting a response's files deletes those archive objects too.
//
// Deleting is ordered so that a retry after a failure part-way finishes the job and never counts twice: the S3
// object first (idempotent), then the item (returning what it held), then the counters, only when this call deleted
// the item. Nothing here logs a key, a file name or a sub.
import { AbortMultipartUploadCommand, DeleteObjectCommand } from '@aws-sdk/client-s3';
import { DeleteCommand, QueryCommand, UpdateCommand, type QueryCommandInput } from '@aws-sdk/lib-dynamodb';
import { archiveKeys } from '../../../shared/responses/model.ts';

/** Anything with the SDK's `send`; stubbed in tests. */
export interface Sender {
  send(command: unknown): Promise<unknown>;
}

export type Raw = Record<string, unknown>;

export const RESP_PREFIX = 'RESP#';
export const QUOTA_SK = 'QUOTA';
export const reqPk = (requestId: string) => `REQ#${requestId}`;
export const obsPk = (sub: string) => `OBS#${sub}`;
export const respSk = (key: string) => `${RESP_PREFIX}${key}`;
export const filePrefix = (key: string) => `FILE#${key}#`;
export const fileSk = (key: string, fileId: string) => `${filePrefix(key)}${fileId}`;
export const uploadPrefix = (key: string) => `UPLOAD#${key}#`;
export const uploadSk = (key: string, uploadId: string) => `${uploadPrefix(key)}${uploadId}`;
export const commentPrefix = (key: string) => `CMT#${key}#`;
export const analysisPrefix = (key: string) => `ANALYSIS#${key}#`;

export interface PurgeDeps {
  db: Sender;
  s3: Sender;
  /** ResponsesTable. */
  table: string;
  /** The observations bucket. */
  bucket: string;
}

/** The response whose files go. */
export interface PurgeTarget {
  requestId: string;
  /** The response's own id (its RESP#<key>). */
  key: string;
  observerSub: string;
}

export interface PurgeOptions {
  /** Release what the files and reservations held from the observer's QUOTA item. */
  quota: boolean;
  /** Keep the response's own counters in step (false when the response item is about to be deleted). */
  response: boolean;
  /** Delete each file's object too (default). False when the caller deletes the whole prefix itself. */
  objects?: boolean;
}

export interface PurgeResult {
  files: number;
  uploads: number;
  bytes: number;
}

const isNamed = (err: unknown, ...names: string[]) => err instanceof Error && names.includes(err.name);

export async function queryAll(db: Sender, input: Omit<QueryCommandInput, 'ExclusiveStartKey'>): Promise<Raw[]> {
  const items: Raw[] = [];
  let start: Raw | undefined;
  do {
    const page = (await db.send(new QueryCommand({ ...input, ExclusiveStartKey: start }))) as { Items?: Raw[]; LastEvaluatedKey?: Raw };
    items.push(...(page.Items ?? []));
    start = page.LastEvaluatedKey;
  } while (start);
  return items;
}

/** Items of one response whose sk starts with `prefix`, read consistently. */
export function itemsWithPrefix(deps: Pick<PurgeDeps, 'db' | 'table'>, requestId: string, prefix: string): Promise<Raw[]> {
  return queryAll(deps.db, {
    TableName: deps.table,
    KeyConditionExpression: 'pk = :pk AND begins_with(sk, :p)',
    ExpressionAttributeValues: { ':pk': reqPk(requestId), ':p': prefix },
    ConsistentRead: true,
  });
}

/**
 * Adds `deltas` to counters of an existing item (never creates one: a missing item, e.g. a quota already erased,
 * is left alone).
 */
export async function addCounters(deps: Pick<PurgeDeps, 'db' | 'table'>, key: { pk: string; sk: string }, deltas: Record<string, number>): Promise<void> {
  const entries = Object.entries(deltas).filter(([, v]) => v !== 0);
  if (!entries.length) return;
  const names: Record<string, string> = {};
  const values: Raw = {};
  const sets = entries.map(([attr, v], i) => {
    names[`#c${i}`] = attr;
    values[`:c${i}`] = v;
    return `#c${i} = #c${i} + :c${i}`;
  });
  try {
    await deps.db.send(
      new UpdateCommand({
        TableName: deps.table,
        Key: key,
        UpdateExpression: `SET ${sets.join(', ')}`,
        ConditionExpression: 'attribute_exists(pk)',
        ExpressionAttributeNames: names,
        ExpressionAttributeValues: values,
      }),
    );
  } catch (err) {
    if (!isNamed(err, 'ConditionalCheckFailedException')) throw err;
  }
}

/** Deletes one item and returns what it held, or undefined when it was already gone. */
export async function take(deps: Pick<PurgeDeps, 'db' | 'table'>, item: Raw): Promise<Raw | undefined> {
  const out = (await deps.db.send(
    new DeleteCommand({ TableName: deps.table, Key: { pk: item.pk, sk: item.sk }, ReturnValues: 'ALL_OLD' }),
  )) as { Attributes?: Raw };
  return out.Attributes;
}

/** Stops an upload on S3: aborts a multipart upload, or deletes what a single PUT may have stored. */
export async function stopUpload(deps: Pick<PurgeDeps, 's3' | 'bucket'>, upload: Raw): Promise<void> {
  const Key = String(upload.s3Key);
  try {
    if (upload.kind === 'multipart') {
      if (typeof upload.s3UploadId === 'string') {
        await deps.s3.send(new AbortMultipartUploadCommand({ Bucket: deps.bucket, Key, UploadId: upload.s3UploadId }));
      }
    } else {
      await deps.s3.send(new DeleteObjectCommand({ Bucket: deps.bucket, Key }));
    }
  } catch (err) {
    if (!isNamed(err, 'NoSuchUpload', 'NotFound', 'NoSuchKey')) throw err;
  }
}

/** Releases one reservation: the upload item goes, and (if this call deleted it) its bytes are freed. */
export async function releaseUpload(deps: PurgeDeps, target: PurgeTarget, upload: Raw, opts: PurgeOptions): Promise<boolean> {
  await stopUpload(deps, upload);
  const gone = await take(deps, upload);
  if (!gone) return false;
  const bytes = Number(gone.bytes ?? 0);
  if (opts.quota) await addCounters(deps, { pk: obsPk(target.observerSub), sk: QUOTA_SK }, { usedBytes: -bytes, reservedBytes: -bytes });
  if (opts.response) {
    await addCounters(deps, { pk: reqPk(target.requestId), sk: respSk(target.key) }, { usedBytes: -bytes, reservedBytes: -bytes, uploads: -1 });
  }
  return true;
}

/** Deletes one completed file: the object, the item, then (if this call deleted it) the counters. */
export async function deleteFile(deps: PurgeDeps, target: PurgeTarget, file: Raw, opts: PurgeOptions): Promise<number | undefined> {
  if (opts.objects !== false) await deps.s3.send(new DeleteObjectCommand({ Bucket: deps.bucket, Key: String(file.s3Key) }));
  const gone = await take(deps, file);
  if (!gone) return undefined;
  const bytes = Number(gone.bytes ?? 0);
  if (opts.quota) await addCounters(deps, { pk: obsPk(target.observerSub), sk: QUOTA_SK }, { usedBytes: -bytes, storedBytes: -bytes });
  if (opts.response) {
    await addCounters(deps, { pk: reqPk(target.requestId), sk: respSk(target.key) }, { usedBytes: -bytes, bytes: -bytes, fileCount: -1 });
  }
  return bytes;
}

/**
 * The response's archive objects (the tar, or a zip's side files; shared/responses ARCHIVE_OBJECT_NAMES), by key:
 * nothing is listed or read, and a key that was never written is no error (S3 deletes are idempotent).
 */
export async function deleteArchive(deps: Pick<PurgeDeps, 's3' | 'bucket'>, target: Pick<PurgeTarget, 'requestId' | 'key'>): Promise<void> {
  for (const Key of archiveKeys(target.requestId, target.key)) {
    try {
      await deps.s3.send(new DeleteObjectCommand({ Bucket: deps.bucket, Key }));
    } catch (err) {
      if (!isNamed(err, 'NotFound', 'NoSuchKey')) throw err;
    }
  }
}

/**
 * Every reservation and completed file of a response: the archive objects (first: they hold every file once
 * archived), then S3 objects and items. The response item stays.
 */
export async function purgeFiles(deps: PurgeDeps, target: PurgeTarget, opts: PurgeOptions): Promise<PurgeResult> {
  const result: PurgeResult = { files: 0, uploads: 0, bytes: 0 };
  if (opts.objects !== false) await deleteArchive(deps, target);
  for (const upload of await itemsWithPrefix(deps, target.requestId, uploadPrefix(target.key))) {
    if (await releaseUpload(deps, target, upload, opts)) result.uploads++;
  }
  for (const file of await itemsWithPrefix(deps, target.requestId, filePrefix(target.key))) {
    const bytes = await deleteFile(deps, target, file, opts);
    if (bytes !== undefined) {
      result.files++;
      result.bytes += bytes;
    }
  }
  return result;
}

/**
 * The whole response: files and reservations (released from the quota when `quota`), comments, and the response
 * item last, so a retry after a failure part-way still finds it.
 */
export async function deleteResponse(deps: PurgeDeps, target: PurgeTarget, quota: boolean): Promise<void> {
  await purgeFiles(deps, target, { quota, response: false });
  for (const comment of await itemsWithPrefix(deps, target.requestId, commentPrefix(target.key))) await take(deps, comment);
  await take(deps, { pk: reqPk(target.requestId), sk: respSk(target.key) });
}

/** A response item as a purge target. */
export const targetOf = (item: Raw): PurgeTarget => ({ requestId: String(item.requestId), key: String(item.id), observerSub: String(item.observerSub) });
