// SPDX-License-Identifier: Apache-2.0
// The daily retention sweep (docs/design/request-responses.md §2 decision 5, §4, §7, §8), invoked by an EventBridge
// schedule after the requests expiry sweep. It reads ResponsesTable's `by-retention` index (lib/response-retention.ts):
//
//   1. Stale reservations (bucket `UPLOAD`, older than 8 days): the multipart upload is aborted (or a single PUT's
//      object deleted) and the reserved bytes go back to the observer's quota and the response.
//   2. Responses due within 30 days (months from two years back to next month): the request's owner is emailed once
//      per request, for the submitted responses not yet warned. The warning is claimed on each response first
//      (`retentionWarnedAt`, conditional), so it is sent once; a failed send gives the claims back for tomorrow.
//   3. Responses due now: every object under the response's prefix is deleted (listed and deleted a page at a time;
//      this includes the analysis archive and its side files, T-083), the file items go and their bytes are released from
//      the observer's quota, then the response becomes `files-expired` and leaves the index (`retainBucket` removed).
//      The record, its totals and its comments stay (§8). A response never submitted (draft, licensed) was never
//      licensed to anyone, so it is deleted whole, like the observer deleting it.
//   4. Quota repair (T-124): quota items due for their weekly check (bucket `QUOTA`) are recomputed from the
//      observer's file and upload items (their responses by `by-observer`), and a counter that drifted (a release
//      lost after its item was deleted) is corrected. The write is conditional on the counters read before the
//      items, so a quota that changed meanwhile is left for the next run.
// Each step is ordered so that a failure part-way is finished by the next run, and never counts twice. Emails carry
// no file name or comment text, only a link (§7). The log carries counts only.
import { DeleteObjectsCommand, ListObjectsV2Command, S3Client } from '@aws-sdk/client-s3';
import { SESv2Client } from '@aws-sdk/client-sesv2';
import { GetCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { config } from '../lib/config.ts';
import { sendEmail, type Email, type Mailer } from '../lib/researcher-email.ts';
import {
  deleteFile, deleteResponse, filePrefix, itemsWithPrefix, queryAll, releaseUpload, reqPk, respSk, uploadPrefix,
  type PurgeDeps, type PurgeTarget, type Raw, type Sender,
} from '../lib/response-files.ts';
import { monthsBetween, QUOTA_BUCKET, quotaCheckOf, UPLOAD_BUCKET, WARNING_DAYS } from '../lib/response-retention.ts';
import { ddb } from '../lib/sessions.ts';
import { canTransition, isEditable, responsePrefix, type ResponseStatus } from '../../../shared/responses/index.ts';

export interface SweepDeps {
  db: Sender;
  s3: Sender;
  mailer: Mailer;
  tables: {
    responses: string;
    /** The request's owner, to warn (read-only). */
    requests: string;
    /** The owner's email address (read-only). */
    profile: string;
  };
  bucket: string;
  /** Milliseconds; Date.now in production. */
  clock: () => number;
}

export interface SweepResult {
  /** Requests whose owner was emailed. */
  warned: number;
  /** Responses whose files were deleted (or, unsubmitted, the response itself). */
  expired: number;
  /** Stale upload reservations released. */
  released: number;
  /** Objects deleted by prefix. */
  objects: number;
  /** Observers' quota items recomputed (T-124)... */
  quotasChecked: number;
  /** ...and of those, the ones whose counters had drifted and were corrected. */
  quotasRepaired: number;
  /** Responses, reservations or quota items left for the next run after an error. */
  failed: number;
}

const DAY_MS = 86_400_000;
export const RETENTION_INDEX = 'by-retention';
/** How far back the sweep looks for responses still due (a run that failed for months still finds them). */
export const LOOKBACK_MONTHS = 24;
/** Keys per DeleteObjects call (S3's limit). */
const DELETE_BATCH = 1000;

const isNamed = (err: unknown, ...names: string[]) => err instanceof Error && names.includes(err.name);
const errorName = (err: unknown) => (err instanceof Error ? err.name : 'unknown');
const purgeDeps = (deps: SweepDeps): PurgeDeps => ({ db: deps.db, s3: deps.s3, table: deps.tables.responses, bucket: deps.bucket });

/** Items of one `retainBucket` whose `retainUntil` is at or before `until` (the index is eventually consistent). */
function due(deps: SweepDeps, bucket: string, until: string): Promise<Raw[]> {
  return queryAll(deps.db, {
    TableName: deps.tables.responses,
    IndexName: RETENTION_INDEX,
    KeyConditionExpression: 'retainBucket = :b AND retainUntil <= :u',
    ExpressionAttributeValues: { ':b': bucket, ':u': until },
  });
}

async function getItem(deps: SweepDeps, table: string, key: Raw, consistent = true): Promise<Raw | undefined> {
  const out = (await deps.db.send(new GetCommand({ TableName: table, Key: key, ...(consistent ? { ConsistentRead: true } : {}) }))) as { Item?: Raw };
  return out.Item;
}

// ------------------------------------------------------------ 1. stale reservations

async function releaseStale(deps: SweepDeps, iso: string, result: SweepResult): Promise<void> {
  for (const listed of await due(deps, UPLOAD_BUCKET, iso)) {
    try {
      const requestId = String(listed.pk).slice('REQ#'.length);
      const upload = await getItem(deps, deps.tables.responses, { pk: listed.pk, sk: listed.sk });
      // Completed or aborted since the index was written.
      if (!upload || String(upload.retainUntil) > iso) continue;
      const response = await getItem(deps, deps.tables.responses, { pk: listed.pk, sk: respSk(String(upload.responseId)) });
      const target: PurgeTarget = { requestId, key: String(upload.responseId), observerSub: String(response?.observerSub ?? '') };
      // Without its response (deleted), there are no counters left to settle: only S3 and the item.
      const counted = response !== undefined;
      if (await releaseUpload(purgeDeps(deps), target, upload, { quota: counted, response: counted })) result.released++;
    } catch (err) {
      result.failed++;
      console.error(JSON.stringify({ event: 'responses-sweep-error', step: 'release', error: errorName(err) }));
    }
  }
}

// ------------------------------------------------------------ 2. warnings

const dateOf = (iso: string) => iso.slice(0, 10);

/** The warning (§7): no file names, no comment text, only a link and the date. */
export function retentionWarningEmail(opts: { name?: string; responses: number; deleteOn: string; siteOrigin: string }): Email {
  const n = opts.responses;
  const lines = [
    opts.name ? `Hello ${opts.name},` : 'Hello,',
    '',
    `The files of ${n === 1 ? 'a response' : `${n} responses`} to one of your science requests on ObservatoryGrid will be deleted on ${dateOf(opts.deleteOn)}, one year after the request closed.`,
    'The responses themselves, their details and their comments stay. See your requests here:',
    '',
    `${opts.siteOrigin.replace(/\/+$/, '')}/requests/mine`,
    '',
    'You receive this email because you published a science request on ObservatoryGrid.',
  ];
  return { subject: 'Files of responses to your request will be deleted in 30 days', text: `${lines.join('\n')}\n` };
}

/** Claims the warning on one response: true when this call set `retentionWarnedAt`. */
async function claim(deps: SweepDeps, r: Raw, iso: string): Promise<boolean> {
  try {
    await deps.db.send(
      new UpdateCommand({
        TableName: deps.tables.responses,
        Key: { pk: r.pk, sk: r.sk },
        UpdateExpression: 'SET retentionWarnedAt = :at',
        ConditionExpression: 'attribute_exists(pk) AND attribute_not_exists(retentionWarnedAt) AND retainUntil = :until',
        ExpressionAttributeValues: { ':at': iso, ':until': r.retainUntil },
      }),
    );
    return true;
  } catch (err) {
    if (isNamed(err, 'ConditionalCheckFailedException')) return false;
    throw err;
  }
}

/** Gives a claim back after a failed send, so the next run tries again. */
async function unclaim(deps: SweepDeps, r: Raw, iso: string): Promise<void> {
  await deps.db.send(
    new UpdateCommand({
      TableName: deps.tables.responses,
      Key: { pk: r.pk, sk: r.sk },
      UpdateExpression: 'REMOVE retentionWarnedAt',
      ConditionExpression: 'retentionWarnedAt = :at',
      ExpressionAttributeValues: { ':at': iso },
    }),
  ).catch(() => undefined);
}

async function ownerAddress(deps: SweepDeps, requestId: string): Promise<{ email: string; name?: string } | undefined> {
  const request = await getItem(deps, deps.tables.requests, { pk: reqPk(requestId), sk: 'META' });
  if (typeof request?.ownerSub !== 'string') return undefined;
  const profile = await getItem(deps, deps.tables.profile, { sub: request.ownerSub }, false);
  if (typeof profile?.email !== 'string' || !profile.email) return undefined;
  const name = [profile.givenName, profile.familyName].filter((n) => typeof n === 'string' && n.trim()).join(' ');
  return { email: profile.email, ...(name ? { name } : {}) };
}

/** The researcher sees submitted responses whose files are still there (§5): only those are warned about. */
const warnable = (status: ResponseStatus) => !isEditable(status) && status !== 'removed' && status !== 'files-expired';

async function warn(deps: SweepDeps, responses: Raw[], iso: string, result: SweepResult): Promise<void> {
  const byRequest = new Map<string, Raw[]>();
  for (const r of responses) {
    if (r.retentionWarnedAt !== undefined || !warnable(r.status as ResponseStatus)) continue;
    const list = byRequest.get(String(r.requestId)) ?? [];
    list.push(r);
    byRequest.set(String(r.requestId), list);
  }
  for (const [requestId, list] of byRequest) {
    const claimed: Raw[] = [];
    try {
      for (const r of list) if (await claim(deps, r, iso)) claimed.push(r);
      if (claimed.length === 0) continue;
      const to = await ownerAddress(deps, requestId);
      // No address (the account was deleted): nothing to send; the claims stay so it isn't tried daily.
      if (!to) continue;
      const deleteOn = claimed.map((r) => String(r.retainUntil)).sort()[0]!;
      await sendEmail(deps.mailer, to.email, retentionWarningEmail({ name: to.name, responses: claimed.length, deleteOn, siteOrigin: deps.mailer.siteOrigin }));
      result.warned++;
    } catch (err) {
      for (const r of claimed) await unclaim(deps, r, iso);
      result.failed++;
      console.error(JSON.stringify({ event: 'responses-sweep-error', step: 'warn', error: errorName(err) }));
    }
  }
}

// ------------------------------------------------------------ 3. expiry

/** Deletes every object under `prefix`, a listed page (≤ 1000 keys) at a time. Returns how many. */
export async function deletePrefix(deps: Pick<SweepDeps, 's3' | 'bucket'>, prefix: string): Promise<number> {
  let deleted = 0;
  let token: string | undefined;
  do {
    const page = (await deps.s3.send(
      new ListObjectsV2Command({ Bucket: deps.bucket, Prefix: prefix, ContinuationToken: token, MaxKeys: DELETE_BATCH }),
    )) as { Contents?: { Key?: string }[]; IsTruncated?: boolean; NextContinuationToken?: string };
    const keys = (page.Contents ?? []).map((o) => o.Key).filter((k): k is string => typeof k === 'string' && k.startsWith(prefix));
    if (keys.length > 0) {
      const out = (await deps.s3.send(
        new DeleteObjectsCommand({ Bucket: deps.bucket, Delete: { Objects: keys.map((Key) => ({ Key })), Quiet: true } }),
      )) as { Errors?: { Code?: string }[] };
      if (out.Errors?.length) throw Object.assign(new Error('DeleteObjects failed'), { name: out.Errors[0]?.Code ?? 'DeleteObjectsError' });
      deleted += keys.length;
    }
    token = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (token);
  return deleted;
}

async function expire(deps: SweepDeps, r: Raw, iso: string, result: SweepResult): Promise<void> {
  const pd = purgeDeps(deps);
  const target: PurgeTarget = { requestId: String(r.requestId), key: String(r.id), observerSub: String(r.observerSub) };
  const status = r.status as ResponseStatus;
  if (isEditable(status)) {
    // Never submitted: nothing was licensed. The response goes whole, its quota released.
    await deleteResponse(pd, target, true);
    result.objects += await deletePrefix(deps, responsePrefix(target.requestId, target.key));
    result.expired++;
    return;
  }
  for (const upload of await itemsWithPrefix(pd, target.requestId, uploadPrefix(target.key))) {
    await releaseUpload(pd, target, upload, { quota: true, response: true });
  }
  result.objects += await deletePrefix(deps, responsePrefix(target.requestId, target.key));
  // The response keeps its totals (bytes, fileCount) as a record of what was submitted; the observer's quota is freed.
  for (const file of await itemsWithPrefix(pd, target.requestId, filePrefix(target.key))) {
    await deleteFile(pd, target, file, { quota: true, response: false, objects: false });
  }
  const next = canTransition(status, 'files-expired');
  await deps.db.send(
    new UpdateCommand({
      TableName: deps.tables.responses,
      Key: { pk: r.pk, sk: r.sk },
      // `removed` (moderation) is final: its files are gone already and it only leaves the index.
      UpdateExpression: next
        ? 'SET #s = :expired, filesExpiredAt = :at, updatedAt = :at REMOVE retainBucket'
        : 'SET updatedAt = :at REMOVE retainBucket',
      // Unchanged since read: a status change meanwhile (analysis finishing) is picked up by the next run.
      ConditionExpression: '#s = :status AND retainUntil = :until',
      ExpressionAttributeNames: { '#s': 'status' },
      ExpressionAttributeValues: { ':at': iso, ':status': status, ':until': r.retainUntil, ...(next ? { ':expired': 'files-expired' } : {}) },
    }),
  );
  if (next) result.expired++;
}

// ------------------------------------------------------------ 4. quota repair

const OBS_PREFIX = 'OBS#';
const BY_OBSERVER = 'by-observer';

/** What the observer's items hold: completed files (stored) and uploads in progress (reserved). */
async function quotaFromItems(deps: SweepDeps, sub: string): Promise<{ storedBytes: number; reservedBytes: number }> {
  const pd = purgeDeps(deps);
  const responses = await queryAll(deps.db, {
    TableName: deps.tables.responses,
    IndexName: BY_OBSERVER,
    KeyConditionExpression: 'observerSub = :s',
    ExpressionAttributeValues: { ':s': sub },
    ProjectionExpression: 'requestId, id',
  });
  let storedBytes = 0;
  let reservedBytes = 0;
  for (const r of responses) {
    const [requestId, key] = [String(r.requestId), String(r.id)];
    for (const f of await itemsWithPrefix(pd, requestId, filePrefix(key))) storedBytes += Number(f.bytes ?? 0);
    for (const u of await itemsWithPrefix(pd, requestId, uploadPrefix(key))) reservedBytes += Number(u.bytes ?? 0);
  }
  return { storedBytes, reservedBytes };
}

/** Recomputes one quota item due for its check; true when its counters had drifted and were corrected. */
export async function repairQuota(deps: SweepDeps, listed: Raw, iso: string): Promise<boolean | undefined> {
  // The counters as they are now, read before the items: the write below is conditional on them.
  const q = await getItem(deps, deps.tables.responses, { pk: listed.pk, sk: listed.sk });
  if (!q || typeof q.retainUntil !== 'string' || q.retainUntil > iso) return undefined;
  const sub = String(q.pk).slice(OBS_PREFIX.length);
  const was = { usedBytes: Number(q.usedBytes ?? 0), storedBytes: Number(q.storedBytes ?? 0), reservedBytes: Number(q.reservedBytes ?? 0) };
  const is = await quotaFromItems(deps, sub);
  const drifted = was.storedBytes !== is.storedBytes || was.reservedBytes !== is.reservedBytes || was.usedBytes !== is.storedBytes + is.reservedBytes;
  const next = quotaCheckOf(iso).retainUntil;
  try {
    await deps.db.send(
      new UpdateCommand({
        TableName: deps.tables.responses,
        Key: { pk: q.pk, sk: q.sk },
        UpdateExpression: drifted
          ? 'SET usedBytes = :used, storedBytes = :stored, reservedBytes = :reserved, retainUntil = :next'
          : 'SET retainUntil = :next',
        ConditionExpression: 'usedBytes = :u0 AND storedBytes = :s0 AND reservedBytes = :r0 AND retainUntil = :due',
        ExpressionAttributeValues: {
          ':u0': was.usedBytes, ':s0': was.storedBytes, ':r0': was.reservedBytes, ':due': q.retainUntil, ':next': next,
          ...(drifted ? { ':used': is.storedBytes + is.reservedBytes, ':stored': is.storedBytes, ':reserved': is.reservedBytes } : {}),
        },
      }),
    );
  } catch (err) {
    // Changed meanwhile (an upload, a delete) or gone (erasure): checked again on the next run.
    if (isNamed(err, 'ConditionalCheckFailedException')) return undefined;
    throw err;
  }
  return drifted;
}

async function repairQuotas(deps: SweepDeps, iso: string, result: SweepResult): Promise<void> {
  for (const listed of await due(deps, QUOTA_BUCKET, iso)) {
    try {
      const repaired = await repairQuota(deps, listed, iso);
      if (repaired === undefined) continue;
      result.quotasChecked++;
      if (repaired) result.quotasRepaired++;
    } catch (err) {
      result.failed++;
      console.error(JSON.stringify({ event: 'responses-sweep-error', step: 'quota', error: errorName(err) }));
    }
  }
}

// ------------------------------------------------------------ the run

export async function sweep(deps: SweepDeps): Promise<SweepResult> {
  const result: SweepResult = { warned: 0, expired: 0, released: 0, objects: 0, quotasChecked: 0, quotasRepaired: 0, failed: 0 };
  const at = deps.clock();
  const iso = new Date(at).toISOString();
  await releaseStale(deps, iso, result);

  const horizon = new Date(at + WARNING_DAYS * DAY_MS).toISOString();
  const first = new Date(at);
  first.setUTCMonth(first.getUTCMonth() - LOOKBACK_MONTHS);
  const toWarn: Raw[] = [];
  for (const month of monthsBetween(first.getTime(), at + WARNING_DAYS * DAY_MS)) {
    for (const listed of await due(deps, month, horizon)) {
      try {
        // The index may lag: decide on the item as it is now.
        const r = await getItem(deps, deps.tables.responses, { pk: listed.pk, sk: listed.sk });
        if (!r || r.retainBucket === undefined || typeof r.retainUntil !== 'string') continue;
        if (r.retainUntil <= iso) await expire(deps, r, iso, result);
        else toWarn.push(r);
      } catch (err) {
        result.failed++;
        console.error(JSON.stringify({ event: 'responses-sweep-error', step: 'expire', error: errorName(err) }));
      }
    }
  }
  await warn(deps, toWarn, iso, result);
  // Last, after this run's releases and expiries have settled their counters.
  await repairQuotas(deps, iso, result);
  console.log(JSON.stringify({ event: 'responses-sweep', ...result }));
  return result;
}

// ------------------------------------------------------------ wiring

let production: SweepDeps | undefined;

function productionDeps(): SweepDeps {
  production ??= {
    db: ddb,
    s3: new S3Client({ requestChecksumCalculation: 'WHEN_REQUIRED', responseChecksumValidation: 'WHEN_REQUIRED' }),
    mailer: {
      client: new SESv2Client({}),
      from: config.emailFrom,
      configurationSet: config.emailConfigurationSet,
      siteOrigin: config.siteOrigin,
    },
    tables: { responses: config.responsesTable, requests: config.requestsTable, profile: config.profileTable },
    bucket: config.observationsBucket,
    clock: Date.now,
  };
  return production;
}

export async function handler(): Promise<SweepResult> {
  return sweep(productionDeps());
}
