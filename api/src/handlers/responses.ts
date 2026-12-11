// SPDX-License-Identifier: Apache-2.0
// Responses to science requests (docs/design/request-responses.md §3–§5, §8, §10; amended by frame-analysis.md):
// observers create a response to their own commitment, accept the Observation License, upload straight to S3 with
// presigned URLs within their quotas, and submit; the request's owner lists submitted responses and marks them
// received (no downloads: frame-analysis.md §2 decision 6); admins with requests:moderate remove a response's files
// (audited). Every route is behind the `responses` flag. Comments (§7): both parties post and read a thread on a
// submitted response; emails carry a link only (lib/response-email.ts). Frame analysis (frame-analysis.md §6–§8;
// T-082): submitting starts the response's Step Functions execution (named after its id; a second start is a no-op)
// and the response becomes `analyzing`; both parties read the rows the analyze task writes (paged, by type) and the
// summary on the response; an admin re-runs a failed analysis (audited); moderation stops a running execution first.
// Photometry (docs/design/photometry.md; T-104): a response to a transit, variable-star or Custom photometry request
// gets `photometryCase` at submit and its execution input says `photometry: true`; both parties read the light
// curve's rows (GET /api/responses/{id}/photometry) and the summary on the response.
//
// Item layout: lib/response-files.ts. A response's id in the API is `<requestId>.<key>`, so every route finds its
// item (pk REQ#<requestId>) without an index; `key` is the response's own id in its sk and S3 prefix.
//
// Quotas (§4, decision 6): starting an upload reserves the declared size in one transaction that also checks both
// quotas (the observer's QUOTA item and the response's usedBytes) and writes the UPLOAD# item, so concurrent
// starts cannot overshoot; completing settles it against HeadObject; aborting releases it.
//
// Access is decided in code: another observer's response, another researcher's request, or a response the owner
// may not see yet answers 404, exactly like a missing one. Nothing here logs a key, a file name, a name or a note.
import { randomUUID } from 'node:crypto';
import {
  CompleteMultipartUploadCommand, CreateMultipartUploadCommand, DeleteObjectCommand, HeadObjectCommand, ListObjectsV2Command, ListPartsCommand,
  PutObjectCommand, S3Client, UploadPartCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { DeleteCommand, GetCommand, PutCommand, QueryCommand, TransactWriteCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import { isCancelled, loadUser } from '../lib/applications.ts';
import { auditPut, type DocClient, type TransactItem } from '../lib/authz.ts';
import { config } from '../lib/config.ts';
import { HttpError, json, type Result } from '../lib/http.ts';
import { api, type AuthedRoute, type Principal, type Routes } from '../lib/middleware.ts';
import {
  analysisPrefix, commentPrefix, filePrefix, fileSk, itemsWithPrefix, obsPk, purgeFiles, QUOTA_SK, queryAll, releaseUpload, reqPk, RESP_PREFIX,
  respSk, take, uploadPrefix, uploadSk, type PurgeDeps, type PurgeTarget, type Raw, type Sender,
} from '../lib/response-files.ts';
import { sendEmail, type Mailer } from '../lib/researcher-email.ts';
import { commentEmail, submittedEmail } from '../lib/response-email.ts';
import { DetailedError, detailed, ID as REQUEST_ID, invalid, type StoredRequest } from '../lib/requests-store.ts';
import { endedAt, quotaCheckOf, retentionOf, setRetention, uploadRetentionOf } from '../lib/response-retention.ts';
import { inspectObject, type Outcome } from '../lib/inspection.ts';
import { ddb } from '../lib/sessions.ts';
import { count } from '../lib/usage.ts';
import { SESv2Client } from '@aws-sdk/client-sesv2';
import { SFNClient } from '@aws-sdk/client-sfn';
import { executionName, stepFunctionsRunner, type AnalysisRunner } from '../lib/analysis-runner.ts';
import {
  FRAME_TYPES, MAX_RECHECKS, RECHECK_INTERVAL_MS, canRecheck, canSubmit, canTransition, checkFile, cleanText, isEditable, MAX_FILES_PER_RESPONSE, MAX_NOTE,
  MAX_PART_URLS_PER_CALL, MAX_RESPONSES_PER_COMMITMENT, OBSERVER_QUOTA_BYTES,
  PRESIGN_SECONDS, RESPONSE_MODES, RESPONSE_QUOTA_BYTES, responseKey, uploadPlan, validateLinks, validateUpload,
  type FileCategory, type Inspection, type ResponseMode, type ResponseNight, type ResponseStatus,
} from '../../../shared/responses/index.ts';
import { OBSERVATION_LICENSE } from '../../../shared/legal/observationLicense.ts';
import { comparisonCredits } from '../../../shared/photometry/comparison-sources.ts';
import { photometryCaseOf, windowCoverage, type PhotometryCase, type PhotometryRow, type PhotometrySummary } from '../../../shared/photometry/results.ts';

// ------------------------------------------------------------ dependencies

export interface ResponsesDeps {
  db: DocClient;
  tables: {
    responses: string;
    /** Read-only, except a commitment's `responses` count on submit. */
    requests: string;
    /** Display names (read-only): the researcher named in the license. */
    profile: string;
    /** Researcher applications (read-only): the institution named in the license. */
    applications: string;
    /** Moderation is audited (authorization.md §5): the entry only. */
    authz: string;
  };
  s3: Sender;
  /** Presigns a PUT or UploadPart for `expiresIn` seconds, signing `signableHeaders` (content-length). */
  presign: (command: PutObjectCommand | UploadPartCommand, options: { expiresIn: number; signableHeaders: Set<string> }) => Promise<string>;
  bucket: string;
  /** Notification emails (SES): link only, never comment text or file names. */
  mailer: Mailer;
  /** Frame-analysis executions (Step Functions). */
  analysis: AnalysisRunner;
  /** Milliseconds; Date.now in production. */
  clock: () => number;
  newId: () => string;
}

const OBSERVER = 'observer';
const REQUESTS_CREATE = 'requests:create';
const REQUESTS_MODERATE = 'requests:moderate';
const COMMIT_PREFIX = 'COMMIT#';
const META_SK = 'META';
/** A moderation reason's length, as for unpublishing a request. */
const MAX_REASON = 500;
/** What the license names when the researcher has no name in their profile. */
export const UNNAMED_RESEARCHER = 'The researcher who published the request';
/** Request states an observer may respond in: a closed or expired request still takes what was observed. */
const RESPONDABLE: readonly string[] = ['published', 'closed', 'expired'];

// ------------------------------------------------------------ stored items

export interface StoredResponse {
  pk: string;
  sk: string;
  id: string;
  requestId: string;
  observerSub: string;
  observerName: string;
  night: ResponseNight;
  trainSummary: unknown;
  siteRegion?: { lat: number; lon: number };
  mode: ResponseMode;
  license?: { version: string; acceptedAt: string; grantees: { researcherName: string; institution?: string } };
  note: string;
  externalLinks: { label: string; url: string }[];
  status: ResponseStatus;
  receivedAt?: string;
  removal?: { reason: string; at: string };
  bytes: number;
  fileCount: number;
  reservedBytes: number;
  uploads: number;
  usedBytes: number;
  retainUntil?: string;
  /** retainUntil's month, the by-retention index's key; dropped once the files have expired (§8). */
  retainBucket?: string;
  /** When the researcher was warned that the files will be deleted (§7), once. */
  retentionWarnedAt?: string;
  filesExpiredAt?: string;
  createdAt: string;
  updatedAt: string;
  submittedAt?: string;
  // Frame analysis (T-082): set on submit and re-run by the API, the rest by the analyze task.
  /** The request's targets at submit: the solver's position hints (frame-analysis.md §3). */
  analysisTargets?: { name: string; raDeg: number; decDeg: number }[];
  /** Analyses started (1 at submit, + 1 per re-run) and the latest execution's name. */
  analysisRuns?: number;
  analysisExecution?: string;
  analysisStartedAt?: string;
  analysisProgress?: { files: number; filesDone: number; rows: number };
  /** The summary as JSON (shared/responses/analysis.ts AnalysisSummary). */
  analysisSummary?: string;
  /** The request-fit report and header-consistency findings as JSON (shared/responses/fit.ts AnalysisReport), set by
   * AnalysisReadyFunction once the analysis has finished (T-100). */
  analysisReport?: string;
  analyzedAt?: string;
  analysisNotifiedAt?: string;
  // Photometry (T-104): the case is set at submit by the API, the rest by the photometry task.
  photometryCase?: PhotometryCase;
  photometryStatus?: 'running' | 'done' | 'failed' | 'none';
  /** The analysis run the photometry belongs to (analysisRuns when it started). */
  photometryRun?: number;
  photometryStartedAt?: string;
  photometryAt?: string;
  photometryProgress?: { series: number; seriesDone: number; frames: number; framesDone: number };
  /** shared/photometry/results.ts PhotometrySummary as JSON. */
  photometrySummary?: string;
}

interface StoredFile {
  pk: string;
  sk: string;
  id: string;
  responseId: string;
  category: string;
  group: string;
  master?: boolean;
  name: string;
  bytes: number;
  s3Key: string;
  uploadedAt: string;
  inspection?: Inspection;
  /** The warnings computed at inspection (observation-inspect.ts); the views compute them again, live. */
  warnings?: unknown[];
  inspectedAt?: string;
  /** "Check again" (§6): the last call and how many there have been, for the per-file rate limit. */
  recheckedAt?: string;
  rechecks?: number;
}

interface StoredUpload {
  pk: string;
  sk: string;
  id: string;
  responseId: string;
  fileId: string;
  category: string;
  group: string;
  master: boolean;
  name: string;
  bytes: number;
  s3Key: string;
  kind: 'put' | 'multipart';
  s3UploadId?: string;
  partBytes?: number;
  parts?: number;
  /** No observerSub: only response items carry it, so by-observer stays sparse (api.yaml ResponsesTable). */
  createdAt: string;
  /** In by-retention under `UPLOAD`: when the sweep may release it as stale (lib/response-retention.ts). */
  retainUntil: string;
  retainBucket: string;
  /** Set by inspection when the object arrived before the upload was completed; carried into the file. */
  inspection?: Inspection;
  warnings?: unknown[];
  inspectedAt?: string;
}

// ------------------------------------------------------------ errors and small helpers

const notFound = () => new HttpError(404, 'not_found', 'No such response.');
const conflict = () => new HttpError(409, 'conflict', 'This response changed meanwhile. Reload it and try again.');
const frozen = () => new HttpError(409, 'frozen', 'This response has been submitted: its files can no longer change.');
const forbidden = () => new HttpError(403, 'forbidden', 'You do not have permission to do that.');
const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const now = (deps: ResponsesDeps) => new Date(deps.clock()).toISOString();
const UUID = REQUEST_ID;
const isNamed = (err: unknown, ...names: string[]) => err instanceof Error && names.includes(err.name);

/** `<requestId>.<key>`: both plain UUIDs. Anything else is 404. */
export function parseResponseId(raw: string | undefined): { requestId: string; key: string } {
  const [requestId = '', key = '', ...rest] = (raw ?? '').split('.');
  if (rest.length || !UUID.test(requestId) || !UUID.test(key)) throw notFound();
  return { requestId, key };
}

export const responseIdOf = (r: Pick<StoredResponse, 'requestId' | 'id'>) => `${r.requestId}.${r.id}`;
const purgeDeps = (deps: ResponsesDeps): PurgeDeps => ({ db: deps.db as unknown as Sender, s3: deps.s3, table: deps.tables.responses, bucket: deps.bucket });
const targetOf = (r: StoredResponse): PurgeTarget => ({ requestId: r.requestId, key: r.id, observerSub: r.observerSub });

async function getItem(deps: ResponsesDeps, table: string, key: Raw): Promise<Raw | undefined> {
  const out = (await deps.db.send(new GetCommand({ TableName: table, Key: key, ConsistentRead: true }))) as { Item?: Raw };
  return out.Item;
}

async function getResponse(deps: ResponsesDeps, requestId: string, key: string): Promise<StoredResponse | undefined> {
  return (await getItem(deps, deps.tables.responses, { pk: reqPk(requestId), sk: respSk(key) })) as StoredResponse | undefined;
}

async function getRequest(deps: ResponsesDeps, requestId: string): Promise<StoredRequest | undefined> {
  return (await getItem(deps, deps.tables.requests, { pk: reqPk(requestId), sk: META_SK })) as StoredRequest | undefined;
}

/** The caller's own response (observer permission and observerSub); anyone else's is 404. */
async function loadOwn(deps: ResponsesDeps, principal: Principal, id: string | undefined): Promise<StoredResponse> {
  const { requestId, key } = parseResponseId(id);
  const r = await getResponse(deps, requestId, key);
  if (!r || r.observerSub !== principal.sub) throw notFound();
  return r;
}

/** Before submit, files and details may change; afterwards the response is frozen. */
function assertEditable(r: StoredResponse): void {
  if (!isEditable(r.status)) throw frozen();
}

/** Uploads need the license (§3) and an unsubmitted response. */
function assertUploadable(r: StoredResponse): void {
  if (r.status === 'draft') throw new HttpError(409, 'license_required', 'Accept the Observation License before uploading.');
  assertEditable(r);
}

async function transact(deps: ResponsesDeps, items: TransactItem[]): Promise<void> {
  await deps.db.send(new TransactWriteCommand({ TransactItems: items }));
}

async function displayNameOf(deps: ResponsesDeps, sub: string): Promise<string | undefined> {
  const out = (await deps.db.send(new GetCommand({ TableName: deps.tables.profile, Key: { sub } }))) as { Item?: Raw };
  const name = [out.Item?.givenName, out.Item?.familyName].filter((n) => typeof n === 'string' && n.trim()).map((n) => String(n).trim()).join(' ');
  return name || undefined;
}

// ------------------------------------------------------------ views

/** A file as both parties see it: no S3 key, never a URL; the inspection and its warnings (§6). */
function fileView(f: StoredFile, request: StoredRequest | undefined, r: StoredResponse): Raw {
  const warnings = request
    ? checkFile({ category: f.category as FileCategory, inspection: f.inspection }, { request: request.data, night: r.night, lonDeg: r.siteRegion?.lon })
    : [];
  return plain({
    id: f.id, category: f.category, group: f.group, master: f.master || undefined, name: f.name, bytes: f.bytes,
    uploadedAt: f.uploadedAt, inspection: f.inspection, warnings,
  });
}

/** A stored JSON attribute (the summary, the report), or null (none yet, or not readable). */
function parsedJson(value: string | undefined): unknown {
  if (typeof value !== 'string') return null;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return null;
  }
}

/**
 * The analysis as both parties see it (frame-analysis.md §7): progress while analyzing, then the summary, and the
 * request-fit report with the header-consistency findings (§3.5, §3.3) once the analysis has finished.
 */
function analysisView(r: StoredResponse): Raw | undefined {
  if (!r.analysisRuns && !r.analysisStartedAt && !r.analysisSummary) return undefined;
  return {
    startedAt: r.analysisStartedAt ?? null,
    analyzedAt: r.analyzedAt ?? null,
    progress: r.analysisProgress ?? null,
    summary: parsedJson(r.analysisSummary),
    report: parsedJson(r.analysisReport),
    runs: r.analysisRuns ?? 1,
  };
}

/**
 * The photometry as both parties see it (photometry.md §4): its case, then progress while it runs and the summary
 * once it has finished. A photometry left from an earlier analysis run is not shown (a re-run measures again).
 */
function photometryView(r: StoredResponse): Raw | undefined {
  if (!r.photometryCase) return undefined;
  const current = r.photometryRun !== undefined && r.photometryRun === (r.analysisRuns ?? 1);
  return {
    case: r.photometryCase,
    status: current ? r.photometryStatus ?? null : null,
    startedAt: current ? r.photometryStartedAt ?? null : null,
    finishedAt: current ? r.photometryAt ?? null : null,
    progress: current ? r.photometryProgress ?? null : null,
    summary: current ? parsedJson(r.photometrySummary) : null,
  };
}

/** What both parties see of a response. Never the observer's sub. */
function sharedView(r: StoredResponse): Raw {
  return plain({
    id: responseIdOf(r), requestId: r.requestId, observerName: r.observerName, night: r.night, trainSummary: r.trainSummary,
    siteRegion: r.siteRegion, mode: r.mode, license: r.license, note: r.note, externalLinks: r.externalLinks,
    status: r.status, receivedAt: r.receivedAt, removal: r.removal, bytes: r.bytes, fileCount: r.fileCount,
    retainUntil: r.retainUntil, createdAt: r.createdAt, updatedAt: r.updatedAt, submittedAt: r.submittedAt,
    analysis: analysisView(r),
    photometry: photometryView(r),
  });
}

/** The observer's own view adds what is in progress. */
const ownerView = (r: StoredResponse): Raw => ({ ...sharedView(r), uploadsInProgress: r.uploads, reservedBytes: r.reservedBytes });

/** The request owner's view (§5): submitted responses only. */
const researcherView = sharedView;

/** The request owner sees a response once submitted (a draft removed by moderation never was). */
const visibleToResearcher = (r: StoredResponse) => r.submittedAt !== undefined && !isEditable(r.status);

async function filesOf(deps: ResponsesDeps, r: StoredResponse): Promise<StoredFile[]> {
  const files = (await itemsWithPrefix(purgeDeps(deps), r.requestId, filePrefix(r.id))) as unknown as StoredFile[];
  return files.sort((a, b) => a.category.localeCompare(b.category) || a.group.localeCompare(b.group) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

async function uploadsOf(deps: ResponsesDeps, r: StoredResponse): Promise<StoredUpload[]> {
  return (await itemsWithPrefix(purgeDeps(deps), r.requestId, uploadPrefix(r.id))) as unknown as StoredUpload[];
}

const uploadView = (u: StoredUpload): Raw =>
  plain({ id: u.id, fileId: u.fileId, category: u.category, group: u.group, name: u.name, bytes: u.bytes, kind: u.kind, partBytes: u.partBytes, parts: u.parts, createdAt: u.createdAt });

// ------------------------------------------------------------ create

function readNight(request: StoredRequest, raw: unknown): ResponseNight {
  const n = (raw ?? {}) as Raw;
  if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) {
    if (n.kind === 'date' && typeof n.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(n.date)) {
      const ms = Date.parse(`${n.date}T00:00:00Z`);
      if (Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === n.date) return { kind: 'date', date: n.date };
    }
    if (n.kind === 'window' && Number.isInteger(n.index) && request.data.time.mode === 'windows') {
      const index = n.index as number;
      if (index >= 0 && index < request.data.time.windows.length) return { kind: 'window', index };
    }
  }
  throw invalid({ night: 'invalid' });
}

function readMode(raw: unknown): ResponseMode {
  if (typeof raw === 'string' && (RESPONSE_MODES as readonly string[]).includes(raw)) return raw as ResponseMode;
  throw invalid({ mode: 'invalid' });
}

const tooManyResponses = () =>
  new HttpError(409, 'too_many_responses', `You can have at most ${MAX_RESPONSES_PER_COMMITMENT} responses to one request. Delete one you have not submitted first.`);

/** How many responses the observer has to the request (consistent; the RESP# items of its partition, counted). */
async function responsesBy(deps: ResponsesDeps, requestId: string, sub: string): Promise<number> {
  let n = 0;
  let start: Raw | undefined;
  do {
    const out = (await deps.db.send(
      new QueryCommand({
        TableName: deps.tables.responses,
        KeyConditionExpression: 'pk = :pk AND begins_with(sk, :p)',
        FilterExpression: 'observerSub = :sub',
        ExpressionAttributeValues: { ':pk': reqPk(requestId), ':p': RESP_PREFIX, ':sub': sub },
        Select: 'COUNT',
        ConsistentRead: true,
        ...(start ? { ExclusiveStartKey: start } : {}),
      }),
    )) as { Count?: number; LastEvaluatedKey?: Raw };
    n += out.Count ?? 0;
    start = out.LastEvaluatedKey;
  } while (start);
  return n;
}

/** A new response to the caller's own commitment (committed or needs-recheck; not withdrawn). */
async function create(deps: ResponsesDeps, principal: Principal, requestId: string | undefined, body: Raw): Promise<Result> {
  if (!requestId || !UUID.test(requestId)) throw new HttpError(404, 'not_found', 'No such request.');
  const request = await getRequest(deps, requestId);
  const commitment = request && (await getItem(deps, deps.tables.requests, { pk: reqPk(requestId), sk: COMMIT_PREFIX + principal.sub }));
  if (!request || !commitment || commitment.status === 'withdrawn') {
    throw new HttpError(404, 'not_found', 'You have no commitment to this request.');
  }
  if (!RESPONDABLE.includes(request.status)) throw new HttpError(409, 'not_open', 'This request no longer takes responses.');
  const night = readNight(request, body.night);
  const mode = readMode(body.mode);
  for (const k of Object.keys(body)) if (!['night', 'mode'].includes(k)) throw invalid({ [k]: 'unknown' });

  if ((await responsesBy(deps, requestId, principal.sub)) >= MAX_RESPONSES_PER_COMMITMENT) throw tooManyResponses();

  const key = deps.newId();
  const iso = now(deps);
  // A response to a request that has already ended is retained from that end, like the others (§8).
  const ended = endedAt(request);
  const item: StoredResponse = {
    pk: reqPk(requestId),
    sk: respSk(key),
    id: key,
    requestId,
    observerSub: principal.sub,
    observerName: typeof commitment.displayName === 'string' && commitment.displayName ? commitment.displayName : 'An observer',
    night,
    trainSummary: commitment.summary,
    siteRegion: commitment.location as StoredResponse['siteRegion'],
    mode,
    note: '',
    externalLinks: [],
    status: 'draft',
    bytes: 0,
    fileCount: 0,
    reservedBytes: 0,
    uploads: 0,
    usedBytes: 0,
    ...(ended ? retentionOf(ended) : {}),
    createdAt: iso,
    updatedAt: iso,
  };
  await deps.db.send(new PutCommand({ TableName: deps.tables.responses, Item: plain(item) as unknown as Raw, ConditionExpression: 'attribute_not_exists(pk)' }));
  // Concurrent creates both passed the count above: counted again (consistently) with this one in, the one that
  // takes the commitment past the cap goes again (it has nothing in it yet). Both may go; never too many stay.
  if ((await responsesBy(deps, requestId, principal.sub)) > MAX_RESPONSES_PER_COMMITMENT) {
    await deps.db.send(new DeleteCommand({ TableName: deps.tables.responses, Key: { pk: item.pk, sk: item.sk } }));
    throw tooManyResponses();
  }
  if (!ended) {
    // The request may have ended while this was written, after its close hook listed the responses: read it again
    // (consistently) and set the retention here if so. Either the hook saw this response or this sees the end.
    const fresh = await getRequest(deps, requestId);
    const endedNow = fresh && endedAt(fresh);
    if (endedNow) {
      await setRetention(deps.db as unknown as Sender, deps.tables.responses, item, endedNow);
      Object.assign(item, retentionOf(endedNow));
    }
  }
  count('event', 'responses.created');
  return json(201, { response: ownerView(item) });
}

// ------------------------------------------------------------ read

/** "My responses" (by-observer), newest first, each with its request's title. */
async function listMine(deps: ResponsesDeps, principal: Principal): Promise<Result> {
  const mine = (await queryAll(deps.db as unknown as Sender, {
    TableName: deps.tables.responses,
    IndexName: 'by-observer',
    KeyConditionExpression: '#o = :sub',
    ExpressionAttributeNames: { '#o': 'observerSub' },
    ExpressionAttributeValues: { ':sub': principal.sub },
    ScanIndexForward: false,
  })) as unknown as StoredResponse[];
  const titles = new Map<string, string | null>();
  const out: Raw[] = [];
  for (const r of mine) {
    if (r.observerSub !== principal.sub || !String(r.sk).startsWith(RESP_PREFIX)) continue;
    if (!titles.has(r.requestId)) titles.set(r.requestId, (await getRequest(deps, r.requestId))?.data.title ?? null);
    out.push({ ...ownerView(r), request: { id: r.requestId, title: titles.get(r.requestId) } });
  }
  return json(200, { responses: out });
}

/**
 * GET /api/responses/{id}, for both parties: the observer who owns it (any status, with uploads in progress), or
 * the request's owner once it is submitted. Anyone else: 404 (403 without either permission).
 */
async function getOne(deps: ResponsesDeps, principal: Principal, id: string | undefined): Promise<Result> {
  if (!principal.has(OBSERVER) && !principal.has(REQUESTS_CREATE)) throw forbidden();
  const { requestId, key } = parseResponseId(id);
  const r = await getResponse(deps, requestId, key);
  if (!r) throw notFound();
  if (principal.has(OBSERVER) && r.observerSub === principal.sub) {
    const request = await getRequest(deps, r.requestId);
    const [files, uploads, quota] = await Promise.all([
      filesOf(deps, r), uploadsOf(deps, r), getItem(deps, deps.tables.responses, { pk: obsPk(r.observerSub), sk: QUOTA_SK }),
    ]);
    return json(200, {
      response: ownerView(r),
      // The observer's storage over all responses (stored and reserved) against OBSERVER_QUOTA_BYTES.
      observerUsedBytes: Math.max(0, Number(quota?.usedBytes ?? 0)),
      files: files.map((f) => fileView(f, request, r)),
      uploads: uploads.map(uploadView),
      submit: isEditable(r.status) ? canSubmitNow(r, files) : null,
      request: request ? { id: request.id, title: request.data.title, status: request.status } : null,
    });
  }
  if (principal.has(REQUESTS_CREATE) && visibleToResearcher(r)) {
    const request = await getRequest(deps, r.requestId);
    if (request && request.ownerSub === principal.sub) {
      const files = await filesOf(deps, r);
      return json(200, { response: researcherView(r), files: files.map((f) => fileView(f, request, r)) });
    }
  }
  throw notFound();
}

/** The request's owner (requests:create): its submitted responses (§5). Another researcher's request is 404. */
async function listForRequest(deps: ResponsesDeps, principal: Principal, requestId: string | undefined): Promise<Result> {
  if (!requestId || !UUID.test(requestId)) throw new HttpError(404, 'not_found', 'No such request.');
  const request = await getRequest(deps, requestId);
  if (!request || request.ownerSub !== principal.sub) throw new HttpError(404, 'not_found', 'No such request.');
  const all = (await itemsWithPrefix(purgeDeps(deps), requestId, RESP_PREFIX)) as unknown as StoredResponse[];
  const shown = all.filter(visibleToResearcher).sort((a, b) => String(a.submittedAt).localeCompare(String(b.submittedAt)) || a.id.localeCompare(b.id));
  return json(200, { responses: shown.map(researcherView) });
}

/**
 * Moderation (requests:moderate): every response to a request that has been submitted, or was removed, as metadata
 * only: never files, comments or the observer's sub (§5). Drafts are the observer's own and stay out.
 */
async function listForModeration(deps: ResponsesDeps, requestId: string | undefined): Promise<Result> {
  if (!requestId || !UUID.test(requestId)) throw new HttpError(404, 'not_found', 'No such request.');
  const all = (await itemsWithPrefix(purgeDeps(deps), requestId, RESP_PREFIX)) as unknown as StoredResponse[];
  const shown = all.filter((r) => r.submittedAt !== undefined || r.status === 'removed');
  shown.sort((a, b) => String(a.submittedAt ?? a.createdAt).localeCompare(String(b.submittedAt ?? b.createdAt)) || a.id.localeCompare(b.id));
  return json(200, { responses: shown.map(sharedView) });
}

// ------------------------------------------------------------ update and delete (before submit)

async function update(deps: ResponsesDeps, principal: Principal, id: string | undefined, body: Raw): Promise<Result> {
  let r = await loadOwn(deps, principal, id);
  assertEditable(r);
  for (const k of Object.keys(body)) if (!['note', 'externalLinks', 'mode', 'confirm'].includes(k)) throw invalid({ [k]: 'unknown' });
  const sets: string[] = ['updatedAt = :at'];
  const values: Raw = { ':at': now(deps) };
  if (body.note !== undefined) {
    const note = cleanText(body.note, MAX_NOTE, false);
    if (!note.ok) throw invalid({ note: note.errors.text ?? 'invalid' });
    sets.push('note = :note');
    values[':note'] = note.value;
  }
  if (body.externalLinks !== undefined) {
    const links = validateLinks(body.externalLinks);
    if (!links.ok) throw invalid(links.errors);
    sets.push('externalLinks = :links');
    values[':links'] = links.value;
  }
  let deleted = 0;
  if (body.mode !== undefined && readMode(body.mode) !== r.mode) {
    // Switching deletes every uploaded file (§3), once confirmed; never while an upload is in progress.
    if (r.uploads > 0) throw new HttpError(409, 'uploads_in_progress', 'Finish or cancel the uploads in progress first.');
    if (r.fileCount > 0 && body.confirm !== true) {
      throw new DetailedError(409, 'confirm_required', 'Switching how you upload deletes the files uploaded so far. Confirm to continue.', { files: r.fileCount });
    }
    deleted = (await purgeFiles(purgeDeps(deps), targetOf(r), { quota: true, response: true })).files;
    sets.push('#m = :mode');
    values[':mode'] = body.mode;
  }
  const condition = ['#s IN (:draft, :licensed)', '#m = :was', 'uploads = :zero'];
  if (values[':mode'] !== undefined) condition.push('fileCount = :zero');
  try {
    await deps.db.send(
      new UpdateCommand({
        TableName: deps.tables.responses,
        Key: { pk: r.pk, sk: r.sk },
        UpdateExpression: `SET ${sets.join(', ')}`,
        ConditionExpression: condition.join(' AND '),
        ExpressionAttributeNames: { '#s': 'status', '#m': 'mode' },
        ExpressionAttributeValues: { ...values, ':draft': 'draft', ':licensed': 'licensed', ':was': r.mode, ':zero': 0 },
      }),
    );
  } catch (err) {
    if (isCancelled(err)) throw conflict();
    throw err;
  }
  r = (await getResponse(deps, r.requestId, r.id)) ?? r;
  if (deleted) count('event', 'responses.mode-switched');
  return json(200, { response: ownerView(r), deletedFiles: deleted });
}

/** Deletes an unsubmitted response: reservations, files, comments, then the item (§11 decision 6: nothing licensed). */
async function remove(deps: ResponsesDeps, principal: Principal, id: string | undefined): Promise<Result> {
  const r = await loadOwn(deps, principal, id);
  assertEditable(r);
  const pd = purgeDeps(deps);
  await purgeFiles(pd, targetOf(r), { quota: true, response: true });
  try {
    await deps.db.send(
      new DeleteCommand({
        TableName: deps.tables.responses,
        Key: { pk: r.pk, sk: r.sk },
        ConditionExpression: '#s IN (:draft, :licensed) AND uploads = :zero AND fileCount = :zero',
        ExpressionAttributeNames: { '#s': 'status' },
        ExpressionAttributeValues: { ':draft': 'draft', ':licensed': 'licensed', ':zero': 0 },
      }),
    );
  } catch (err) {
    if (isCancelled(err)) throw conflict();
    throw err;
  }
  // Comments last (T-073 writes them); the response is already gone, so none can be added.
  for (const c of await itemsWithPrefix(pd, r.requestId, commentPrefix(r.id))) {
    await deps.db.send(new DeleteCommand({ TableName: deps.tables.responses, Key: { pk: c.pk, sk: c.sk } }));
  }
  count('event', 'responses.deleted');
  return json(200, { deleted: true });
}

// ------------------------------------------------------------ license (§3, §9)

/** The researcher and the institution of their approved application, as named when the license is accepted. */
async function grantees(deps: ResponsesDeps, ownerSub: string): Promise<{ researcherName: string; institution?: string }> {
  const researcherName = (await displayNameOf(deps, ownerSub)) ?? UNNAMED_RESEARCHER;
  const { apps } = await loadUser(deps.db, deps.tables.applications, ownerSub);
  const approved = apps.filter((a) => a.status === 'approved').sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  const institution = approved?.form.institutionKind === 'independent' ? undefined : approved?.form.institution?.trim() || undefined;
  return institution ? { researcherName, institution } : { researcherName };
}

async function acceptLicense(deps: ResponsesDeps, principal: Principal, id: string | undefined, body: Raw): Promise<Result> {
  const r = await loadOwn(deps, principal, id);
  if (r.license || r.status !== 'draft') {
    if (!isEditable(r.status)) throw frozen();
    throw new HttpError(409, 'already_licensed', 'The license for this response was already accepted.');
  }
  if (body.version !== OBSERVATION_LICENSE.version) {
    throw new DetailedError(409, 'license_version', 'The Observation License has changed. Read the current version and accept it.', {
      version: OBSERVATION_LICENSE.version,
    });
  }
  const request = await getRequest(deps, r.requestId);
  if (!request) throw notFound();
  const license = { version: OBSERVATION_LICENSE.version, acceptedAt: now(deps), grantees: await grantees(deps, request.ownerSub) };
  try {
    await deps.db.send(
      new UpdateCommand({
        TableName: deps.tables.responses,
        Key: { pk: r.pk, sk: r.sk },
        UpdateExpression: 'SET license = :l, #s = :licensed, updatedAt = :at',
        ConditionExpression: '#s = :draft AND attribute_not_exists(license)',
        ExpressionAttributeNames: { '#s': 'status' },
        ExpressionAttributeValues: { ':l': license, ':licensed': 'licensed', ':draft': 'draft', ':at': license.acceptedAt },
      }),
    );
  } catch (err) {
    if (isCancelled(err)) throw conflict();
    throw err;
  }
  count('event', 'responses.licensed');
  return json(200, { response: ownerView({ ...r, license, status: 'licensed', updatedAt: license.acceptedAt }) });
}

// ------------------------------------------------------------ uploads (§4)

export const quotaError = (which: 'observer' | 'response') =>
  which === 'observer'
    ? new HttpError(409, 'quota', 'This upload would take you past the 1 TB you can store. Delete files from responses you have not submitted.')
    : new HttpError(409, 'response_quota', 'This upload would take the response past 200 GB.');

/** The size of part `n` (1-based) of a multipart upload: 64 MiB, the last one the rest. */
export function partLength(u: Pick<StoredUpload, 'bytes' | 'partBytes' | 'parts'>, n: number): number {
  const size = u.partBytes ?? 0;
  return n < (u.parts ?? 0) ? size : u.bytes - size * ((u.parts ?? 1) - 1);
}

/**
 * Reserves the declared size against both quotas and records the upload, in one transaction (§4): the observer's
 * QUOTA (created on first use) must stay within 1 TB, the response within 200 GB; it must still be licensed and in
 * the same mode, and a zip response takes one file.
 */
async function reserve(deps: ResponsesDeps, r: StoredResponse, upload: StoredUpload): Promise<void> {
  const b = upload.bytes;
  const quotaCheck = quotaCheckOf(upload.createdAt);
  // Files per response (T-124): completed and in progress each stay under the cap here; settle() holds completed
  // files to it exactly, and startUpload refuses once both together reach it.
  const responseCondition = ['#s = :licensed', '#m = :mode', 'usedBytes <= :room', 'fileCount < :maxFiles', 'uploads < :maxFiles'];
  if (r.mode === 'zip') responseCondition.push('fileCount = :zero', 'uploads = :zero');
  try {
    await transact(deps, [
      {
        Update: {
          TableName: deps.tables.responses,
          Key: { pk: obsPk(r.observerSub), sk: QUOTA_SK },
          // A new quota item joins the retention index, so the sweep checks its counters weekly (T-124).
          UpdateExpression:
            'SET usedBytes = if_not_exists(usedBytes, :zero) + :b, reservedBytes = if_not_exists(reservedBytes, :zero) + :b, storedBytes = if_not_exists(storedBytes, :zero), ' +
            'retainBucket = if_not_exists(retainBucket, :qb), retainUntil = if_not_exists(retainUntil, :qdue)',
          ConditionExpression: 'attribute_not_exists(usedBytes) OR usedBytes <= :room',
          ExpressionAttributeValues: {
            ':b': b, ':zero': 0, ':room': OBSERVER_QUOTA_BYTES - b, ':qb': quotaCheck.retainBucket, ':qdue': quotaCheck.retainUntil,
          },
        },
      },
      {
        Update: {
          TableName: deps.tables.responses,
          Key: { pk: r.pk, sk: r.sk },
          UpdateExpression: 'SET usedBytes = usedBytes + :b, reservedBytes = reservedBytes + :b, uploads = uploads + :one, updatedAt = :at',
          ConditionExpression: responseCondition.join(' AND '),
          ExpressionAttributeNames: { '#s': 'status', '#m': 'mode' },
          ExpressionAttributeValues: {
            ':b': b, ':one': 1, ':at': upload.createdAt, ':licensed': 'licensed', ':mode': r.mode, ':room': RESPONSE_QUOTA_BYTES - b,
            ':maxFiles': MAX_FILES_PER_RESPONSE, ...(r.mode === 'zip' ? { ':zero': 0 } : {}),
          },
        },
      },
      { Put: { TableName: deps.tables.responses, Item: plain(upload) as unknown as Raw, ConditionExpression: 'attribute_not_exists(pk)' } },
    ]);
  } catch (err) {
    if (!isCancelled(err)) throw err;
    // Which condition failed: read both again and say why.
    const quota = await getItem(deps, deps.tables.responses, { pk: obsPk(r.observerSub), sk: QUOTA_SK });
    if (quota && Number(quota.usedBytes ?? 0) + b > OBSERVER_QUOTA_BYTES) throw quotaError('observer');
    const fresh = await getResponse(deps, r.requestId, r.id);
    if (!fresh) throw notFound();
    if (fresh.status !== 'licensed' || fresh.mode !== r.mode) throw conflict();
    if (fresh.usedBytes + b > RESPONSE_QUOTA_BYTES) throw quotaError('response');
    if (r.mode === 'zip' && (fresh.fileCount > 0 || fresh.uploads > 0)) throw zipOne();
    if (fresh.fileCount + fresh.uploads >= MAX_FILES_PER_RESPONSE) throw tooManyFiles();
    throw conflict();
  }
}

const tooManyFiles = () =>
  new HttpError(409, 'too_many_files', `A response holds at most ${MAX_FILES_PER_RESPONSE.toLocaleString('en-US')} files. Pack frames into a zip, or start another response.`);

const zipOne = () => new HttpError(409, 'zip_one_file', 'A zip response holds one file. Delete it (or cancel its upload) first.');

/** A presigned single PUT, signed with the exact Content-Length (§4). */
async function putUrl(deps: ResponsesDeps, u: StoredUpload): Promise<string> {
  return deps.presign(new PutObjectCommand({ Bucket: deps.bucket, Key: u.s3Key, ContentLength: u.bytes }), {
    expiresIn: PRESIGN_SECONDS,
    signableHeaders: new Set(['content-length']),
  });
}

async function startUpload(deps: ResponsesDeps, principal: Principal, id: string | undefined, body: Raw): Promise<Result> {
  const r = await loadOwn(deps, principal, id);
  assertUploadable(r);
  const checked = validateUpload(r.mode, {
    category: String(body.category ?? ''), group: String(body.group ?? ''), name: String(body.name ?? ''),
    bytes: body.bytes as number, master: body.master === true,
  });
  if (!checked.ok) throw invalid(checked.errors);
  const v = checked.value;
  if (r.mode === 'zip' && (r.fileCount > 0 || r.uploads > 0)) throw zipOne();
  if (r.usedBytes + v.bytes > RESPONSE_QUOTA_BYTES) throw quotaError('response');
  if (r.fileCount + r.uploads >= MAX_FILES_PER_RESPONSE) throw tooManyFiles();

  const plan = uploadPlan(v.bytes, v.format);
  const fileId = deps.newId();
  const upload: StoredUpload = {
    pk: r.pk,
    sk: uploadSk(r.id, ''),
    id: deps.newId(),
    responseId: r.id,
    fileId,
    category: v.category,
    group: v.group,
    master: v.master,
    name: v.name,
    bytes: v.bytes,
    s3Key: responseKey(r.requestId, r.id, v.category, v.group, fileId, v.name),
    kind: plan.kind,
    ...(plan.kind === 'multipart' ? { partBytes: plan.partBytes, parts: plan.parts } : {}),
    createdAt: now(deps),
    retainUntil: '',
    retainBucket: '',
  };
  Object.assign(upload, uploadRetentionOf(upload.createdAt));
  upload.sk = uploadSk(r.id, upload.id);
  await reserve(deps, r, upload);

  try {
    if (plan.kind === 'multipart') {
      const out = (await deps.s3.send(new CreateMultipartUploadCommand({ Bucket: deps.bucket, Key: upload.s3Key }))) as { UploadId?: string };
      if (!out.UploadId) throw new Error('S3 returned no upload id');
      upload.s3UploadId = out.UploadId;
      await deps.db.send(
        new UpdateCommand({
          TableName: deps.tables.responses,
          Key: { pk: upload.pk, sk: upload.sk },
          UpdateExpression: 'SET s3UploadId = :u',
          ConditionExpression: 'attribute_exists(pk)',
          ExpressionAttributeValues: { ':u': out.UploadId },
        }),
      );
      count('event', 'responses.upload-started', 'multipart');
      return json(201, { upload: { ...uploadView(upload), expiresInSeconds: PRESIGN_SECONDS } });
    }
    const url = await putUrl(deps, upload);
    count('event', 'responses.upload-started', 'put');
    return json(201, { upload: { ...uploadView(upload), url, method: 'PUT', headers: { 'Content-Length': String(upload.bytes) }, expiresInSeconds: PRESIGN_SECONDS } });
  } catch (err) {
    // The reservation must not outlive a failed start.
    await releaseUpload(purgeDeps(deps), targetOf(r), upload as unknown as Raw, { quota: true, response: true });
    throw err;
  }
}

async function loadUpload(deps: ResponsesDeps, r: StoredResponse, uploadId: string | undefined): Promise<StoredUpload> {
  if (!uploadId || !UUID.test(uploadId)) throw new HttpError(404, 'not_found', 'No such upload.');
  const u = (await getItem(deps, deps.tables.responses, { pk: r.pk, sk: uploadSk(r.id, uploadId) })) as StoredUpload | undefined;
  if (!u) throw new HttpError(404, 'not_found', 'No such upload.');
  return u;
}

const multipartOnly = () => new HttpError(409, 'not_multipart', 'This upload is a single PUT; it has no parts.');

/** Presigned part URLs (§4): at most 100 per call, each signed with its exact length. */
async function partUrls(deps: ResponsesDeps, principal: Principal, id: string | undefined, uploadId: string | undefined, body: Raw): Promise<Result> {
  const r = await loadOwn(deps, principal, id);
  assertUploadable(r);
  const u = await loadUpload(deps, r, uploadId);
  if (u.kind !== 'multipart' || !u.s3UploadId) throw multipartOnly();
  const raw = body.partNumbers;
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_PART_URLS_PER_CALL) throw invalid({ partNumbers: 'invalid' });
  const numbers = [...new Set(raw)];
  if (numbers.some((n) => !Number.isInteger(n) || (n as number) < 1 || (n as number) > (u.parts ?? 0))) throw invalid({ partNumbers: 'out_of_range' });
  const parts: Raw[] = [];
  for (const n of numbers as number[]) {
    const url = await deps.presign(
      new UploadPartCommand({ Bucket: deps.bucket, Key: u.s3Key, UploadId: u.s3UploadId, PartNumber: n, ContentLength: partLength(u, n) }),
      { expiresIn: PRESIGN_SECONDS, signableHeaders: new Set(['content-length']) },
    );
    parts.push({ partNumber: n, url, bytes: partLength(u, n) });
  }
  return json(200, { parts, expiresInSeconds: PRESIGN_SECONDS });
}

/** The parts S3 already has (resuming after a dropped connection). */
async function listParts(deps: ResponsesDeps, principal: Principal, id: string | undefined, uploadId: string | undefined): Promise<Result> {
  const r = await loadOwn(deps, principal, id);
  const u = await loadUpload(deps, r, uploadId);
  if (u.kind !== 'multipart' || !u.s3UploadId) throw multipartOnly();
  const parts: Raw[] = [];
  let marker: string | undefined;
  for (;;) {
    const out = (await deps.s3.send(
      new ListPartsCommand({ Bucket: deps.bucket, Key: u.s3Key, UploadId: u.s3UploadId, PartNumberMarker: marker }),
    )) as { Parts?: { PartNumber?: number; ETag?: string; Size?: number }[]; IsTruncated?: boolean; NextPartNumberMarker?: string };
    for (const p of out.Parts ?? []) parts.push({ partNumber: p.PartNumber, etag: p.ETag, bytes: p.Size });
    if (!out.IsTruncated || !out.NextPartNumberMarker) break;
    marker = out.NextPartNumberMarker;
  }
  return json(200, { parts, partBytes: u.partBytes, totalParts: u.parts });
}

function readParts(u: StoredUpload, raw: unknown): { PartNumber: number; ETag: string }[] {
  if (!Array.isArray(raw) || raw.length !== u.parts) throw invalid({ parts: 'every_part_required' });
  const parts = raw.map((p: unknown) => {
    const part = (p ?? {}) as Raw;
    if (!Number.isInteger(part.partNumber) || typeof part.etag !== 'string' || !part.etag || part.etag.length > 200) throw invalid({ parts: 'invalid' });
    return { PartNumber: part.partNumber as number, ETag: part.etag };
  });
  parts.sort((a, b) => a.PartNumber - b.PartNumber);
  if (parts.some((p, i) => p.PartNumber !== i + 1)) throw invalid({ parts: 'every_part_required' });
  return parts;
}

const httpStatus = (err: unknown) => (err as { $metadata?: { httpStatusCode?: number } } | null)?.$metadata?.httpStatusCode;

/**
 * The object's size on S3, or undefined when there is none yet (T-124). S3 answers HeadObject on a missing key with
 * 404 only to a caller allowed to list the bucket, otherwise 403; ResponsesRole may list only under responses/
 * (s3:prefix), which HeadObject's own check may not count. So a 403 is confirmed by listing exactly that key: not
 * listed means missing (409 upload_incomplete for the caller); listed means a real permission problem, rethrown.
 */
async function sizeOnS3(deps: ResponsesDeps, key: string): Promise<number | undefined> {
  try {
    const head = (await deps.s3.send(new HeadObjectCommand({ Bucket: deps.bucket, Key: key }))) as { ContentLength?: number };
    return Number(head.ContentLength ?? 0);
  } catch (err) {
    if (isNamed(err, 'NotFound', 'NoSuchKey') || httpStatus(err) === 404) return undefined;
    if (!isNamed(err, 'Forbidden', 'AccessDenied') && httpStatus(err) !== 403) throw err;
    const listed = (await deps.s3.send(new ListObjectsV2Command({ Bucket: deps.bucket, Prefix: key, MaxKeys: 1 }))) as { Contents?: { Key?: string }[] };
    if (!(listed.Contents ?? []).some((o) => o.Key === key)) return undefined;
    throw err;
  }
}

/**
 * Completes an upload (§4): for a multipart one, asks S3 to assemble the parts; then reads the real size. An object
 * larger than declared is deleted and refused; otherwise the reservation is settled into a file, in one
 * transaction with the quota and the response's totals.
 */
async function completeUpload(deps: ResponsesDeps, principal: Principal, id: string | undefined, uploadId: string | undefined, body: Raw): Promise<Result> {
  const r = await loadOwn(deps, principal, id);
  const u = await loadUpload(deps, r, uploadId);
  assertUploadable(r);
  if (u.kind === 'multipart') {
    if (!u.s3UploadId) throw multipartOnly();
    const parts = readParts(u, body.parts);
    try {
      await deps.s3.send(new CompleteMultipartUploadCommand({ Bucket: deps.bucket, Key: u.s3Key, UploadId: u.s3UploadId, MultipartUpload: { Parts: parts } }));
    } catch (err) {
      // NoSuchUpload after a completion whose answer was lost: the object is there, settle it below.
      if (isNamed(err, 'InvalidPart', 'InvalidPartOrder', 'EntityTooSmall')) {
        throw new HttpError(409, 'upload_incomplete', 'Some parts are missing or did not match. Upload them again, then complete.');
      }
      if (!isNamed(err, 'NoSuchUpload')) throw err;
    }
  }
  const size = await sizeOnS3(deps, u.s3Key);
  if (size === undefined) throw new HttpError(409, 'upload_incomplete', 'The file has not arrived yet. Upload it, then complete.');
  const pd = purgeDeps(deps);
  if (size > u.bytes || size === 0) {
    await deps.s3.send(new DeleteObjectCommand({ Bucket: deps.bucket, Key: u.s3Key }));
    await releaseUpload(pd, targetOf(r), u as unknown as Raw, { quota: true, response: true });
    count('event', 'responses.upload-refused', 'size');
    throw new HttpError(409, 'size_mismatch', 'The file that arrived is not the size you declared. Upload it again.');
  }
  const iso = now(deps);
  // Inspection may have stored its result on the upload already (the object arrived before this call): it moves to
  // the file. The upload's delete is conditional on that result being the one read, so a result written meanwhile
  // cancels the transaction, and the upload is read again (observation-inspect.ts).
  let current: StoredUpload = u;
  for (let attempt = 0; ; attempt++) {
    const file = fileOf(r, current, size, iso);
    try {
      await settle(deps, r, current, file, size);
    } catch (err) {
      if (!isCancelled(err)) throw err;
      // Completed meanwhile (a retry), or the response changed (removed by moderation): say so; nothing is counted twice.
      const done = await getItem(deps, deps.tables.responses, { pk: r.pk, sk: file.sk });
      if (done) return json(200, { file: fileView(done as unknown as StoredFile, undefined, r) });
      const again = (await getItem(deps, deps.tables.responses, { pk: current.pk, sk: current.sk })) as StoredUpload | undefined;
      if (attempt < 2 && again && again.inspectedAt !== current.inspectedAt) {
        current = again;
        continue;
      }
      // Concurrent starts near the cap: this one would take the response past its files (T-124). Refused like an
      // oversized object: deleted, the reservation released.
      const fresh = again && (await getResponse(deps, r.requestId, r.id));
      if (fresh && fresh.status === 'licensed' && fresh.fileCount >= MAX_FILES_PER_RESPONSE) {
        await deps.s3.send(new DeleteObjectCommand({ Bucket: deps.bucket, Key: u.s3Key }));
        await releaseUpload(pd, targetOf(r), again as unknown as Raw, { quota: true, response: true });
        count('event', 'responses.upload-refused', 'files');
        throw tooManyFiles();
      }
      throw conflict();
    }
    count('event', 'responses.upload-completed', u.kind);
    return json(201, { file: fileView(file, undefined, r) });
  }
}

function fileOf(r: StoredResponse, u: StoredUpload, size: number, iso: string): StoredFile {
  return {
    pk: r.pk,
    sk: fileSk(r.id, u.fileId),
    id: u.fileId,
    responseId: r.id,
    category: u.category,
    group: u.group,
    ...(u.master ? { master: true } : {}),
    name: u.name,
    bytes: size,
    s3Key: u.s3Key,
    uploadedAt: iso,
    ...(u.inspectedAt ? { inspection: u.inspection, warnings: u.warnings, inspectedAt: u.inspectedAt } : {}),
  };
}

/** The reservation becomes the file, in one transaction with the quota and the response's totals. */
async function settle(deps: ResponsesDeps, r: StoredResponse, u: StoredUpload, file: StoredFile, size: number): Promise<void> {
  const iso = file.uploadedAt;
  const unused = u.bytes - size;
  const sameInspection = u.inspectedAt
    ? { ConditionExpression: 'attribute_exists(pk) AND inspectedAt = :inspected', ExpressionAttributeValues: { ':inspected': u.inspectedAt } }
    : { ConditionExpression: 'attribute_exists(pk) AND attribute_not_exists(inspectedAt)' };
  await transact(deps, [
    {
      Update: {
        TableName: deps.tables.responses,
        Key: { pk: obsPk(r.observerSub), sk: QUOTA_SK },
        UpdateExpression: 'SET usedBytes = usedBytes + :freed, storedBytes = storedBytes + :size, reservedBytes = reservedBytes + :released',
        ConditionExpression: 'attribute_exists(pk)',
        ExpressionAttributeValues: { ':freed': -unused, ':size': size, ':released': -u.bytes },
      },
    },
    {
      Update: {
        TableName: deps.tables.responses,
        Key: { pk: r.pk, sk: r.sk },
        UpdateExpression:
          'SET usedBytes = usedBytes + :freed, bytes = bytes + :size, reservedBytes = reservedBytes + :released, fileCount = fileCount + :one, uploads = uploads + :less, updatedAt = :at',
        ConditionExpression: '#s = :licensed AND fileCount < :maxFiles',
        ExpressionAttributeNames: { '#s': 'status' },
        ExpressionAttributeValues: {
          ':freed': -unused, ':size': size, ':released': -u.bytes, ':one': 1, ':less': -1, ':at': iso, ':licensed': 'licensed',
          ':maxFiles': MAX_FILES_PER_RESPONSE,
        },
      },
    },
    { Put: { TableName: deps.tables.responses, Item: plain(file) as unknown as Raw, ConditionExpression: 'attribute_not_exists(pk)' } },
    { Delete: { TableName: deps.tables.responses, Key: { pk: u.pk, sk: u.sk }, ...sameInspection } },
  ]);
}

/** Cancels an upload: S3 forgets it and the reservation is released. */
async function abortUpload(deps: ResponsesDeps, principal: Principal, id: string | undefined, uploadId: string | undefined): Promise<Result> {
  const r = await loadOwn(deps, principal, id);
  const u = await loadUpload(deps, r, uploadId);
  await releaseUpload(purgeDeps(deps), targetOf(r), u as unknown as Raw, { quota: true, response: true });
  count('event', 'responses.upload-aborted');
  return json(200, { aborted: true });
}

/** Deletes one completed file before submit. The item and counters change first, conditional on not submitted. */
async function deleteOneFile(deps: ResponsesDeps, principal: Principal, id: string | undefined, fileId: string | undefined): Promise<Result> {
  const r = await loadOwn(deps, principal, id);
  assertEditable(r);
  if (!fileId || !UUID.test(fileId)) throw new HttpError(404, 'not_found', 'No such file.');
  const f = (await getItem(deps, deps.tables.responses, { pk: r.pk, sk: fileSk(r.id, fileId) })) as StoredFile | undefined;
  if (!f) throw new HttpError(404, 'not_found', 'No such file.');
  try {
    // Frozen at submit: the response must still be licensed when the file goes.
    await transact(deps, [
      { Delete: { TableName: deps.tables.responses, Key: { pk: f.pk, sk: f.sk }, ConditionExpression: 'attribute_exists(pk)' } },
      {
        Update: {
          TableName: deps.tables.responses,
          Key: { pk: r.pk, sk: r.sk },
          UpdateExpression: 'SET usedBytes = usedBytes + :less, bytes = bytes + :less, fileCount = fileCount + :minus, updatedAt = :at',
          ConditionExpression: '#s = :licensed',
          ExpressionAttributeNames: { '#s': 'status' },
          ExpressionAttributeValues: { ':less': -f.bytes, ':minus': -1, ':at': now(deps), ':licensed': 'licensed' },
        },
      },
      {
        Update: {
          TableName: deps.tables.responses,
          Key: { pk: obsPk(r.observerSub), sk: QUOTA_SK },
          UpdateExpression: 'SET usedBytes = usedBytes + :less, storedBytes = storedBytes + :less',
          ConditionExpression: 'attribute_exists(pk)',
          ExpressionAttributeValues: { ':less': -f.bytes },
        },
      },
    ]);
  } catch (err) {
    if (!isCancelled(err)) throw err;
    const fresh = await getResponse(deps, r.requestId, r.id);
    if (fresh && !isEditable(fresh.status)) throw frozen();
    throw conflict();
  }
  await deps.s3.send(new DeleteObjectCommand({ Bucket: deps.bucket, Key: f.s3Key }));
  count('event', 'responses.file-deleted');
  return json(200, { deleted: true });
}

/**
 * POST /api/responses/{id}/files/{fid}/inspect (the observer's "Check again", §6): a file whose inspection failed
 * (canRecheck: none stored 10 minutes after the upload, or unreadable) is inspected again, here, by the same code
 * as on arrival (lib/inspection.ts), and the file comes back with its result. Owner only, before submit (when a
 * failed zip blocks submitting). Rate-limited per file: one call a minute and MAX_RECHECKS in all, claimed with a
 * conditional write before anything is read. Logs the response id and the outcome only.
 */
async function recheckFile(deps: ResponsesDeps, principal: Principal, id: string | undefined, fileId: string | undefined): Promise<Result> {
  const r = await loadOwn(deps, principal, id);
  assertEditable(r);
  if (!fileId || !UUID.test(fileId)) throw new HttpError(404, 'not_found', 'No such file.');
  const f = (await getItem(deps, deps.tables.responses, { pk: r.pk, sk: fileSk(r.id, fileId) })) as StoredFile | undefined;
  if (!f) throw new HttpError(404, 'not_found', 'No such file.');
  if (!canRecheck(f, deps.clock())) {
    throw new HttpError(409, 'not_failed', f.inspection ? 'This file has been checked already.' : 'This file is still being checked. Try again in a few minutes.');
  }
  try {
    await deps.db.send(
      new UpdateCommand({
        TableName: deps.tables.responses,
        Key: { pk: f.pk, sk: f.sk },
        UpdateExpression: 'SET recheckedAt = :now, rechecks = if_not_exists(rechecks, :zero) + :one',
        ConditionExpression:
          'attribute_exists(pk) AND (attribute_not_exists(recheckedAt) OR recheckedAt <= :cutoff) AND (attribute_not_exists(rechecks) OR rechecks < :max)',
        ExpressionAttributeValues: {
          ':now': now(deps), ':zero': 0, ':one': 1, ':max': MAX_RECHECKS,
          ':cutoff': new Date(deps.clock() - RECHECK_INTERVAL_MS).toISOString(),
        },
      }),
    );
  } catch (err) {
    if (!isCancelled(err)) throw err;
    const fresh = (await getItem(deps, deps.tables.responses, { pk: f.pk, sk: f.sk })) as StoredFile | undefined;
    if (!fresh) throw new HttpError(404, 'not_found', 'No such file.');
    if ((fresh.rechecks ?? 0) >= MAX_RECHECKS) {
      throw new HttpError(429, 'rate_limited', 'This file has been checked again too many times. Delete it and upload it again.');
    }
    throw new HttpError(429, 'rate_limited', 'This file was checked a moment ago. Wait a minute and try again.');
  }
  const inspectDeps = { db: deps.db, s3: deps.s3, tables: { responses: deps.tables.responses, requests: deps.tables.requests }, bucket: deps.bucket, clock: deps.clock };
  const key = { requestId: r.requestId, responseKey: r.id, fileId: f.id, s3Key: f.s3Key };
  let outcome: Outcome;
  try {
    ({ outcome } = await inspectObject(inspectDeps, key, f.bytes));
  } catch (err) {
    console.error('responses: check again failed', { responseId: `${r.requestId}.${r.id}`, error: err instanceof Error ? err.name : 'Error' });
    throw new HttpError(503, 'inspection_failed', 'The file could not be checked. Try again later.');
  }
  console.log(JSON.stringify({ event: 'responses.recheck', outcome, responseId: `${r.requestId}.${r.id}` }));
  count('event', 'responses.file-rechecked');
  const [file, request] = await Promise.all([
    getItem(deps, deps.tables.responses, { pk: f.pk, sk: f.sk }) as Promise<StoredFile | undefined>,
    getRequest(deps, r.requestId),
  ]);
  if (!file || outcome === 'gone' || outcome === 'orphan') throw new HttpError(404, 'not_found', 'No such file.');
  return json(200, { file: fileView(file, request, r) });
}

// ------------------------------------------------------------ submit (§4)

function canSubmitNow(r: StoredResponse, files: StoredFile[]): { ok: boolean; reasons: string[] } {
  const check = canSubmit(files);
  const reasons = [...check.reasons];
  if (r.status === 'draft') reasons.unshift('Accept the Observation License first.');
  if (r.uploads > 0) reasons.push('Wait for the uploads in progress to finish, or cancel them.');
  return { ok: reasons.length === 0, reasons };
}

/** At most this many request targets are kept as solver hints. */
const MAX_ANALYSIS_TARGETS = 50;

/** The request's targets with a usable position: the analyze task's solver hints (frame-analysis.md §3). */
function analysisTargets(request: StoredRequest | undefined): { name: string; raDeg: number; decDeg: number }[] {
  const targets = (request?.data.targets ?? []) as { name?: unknown; raDeg?: unknown; decDeg?: unknown }[];
  return targets
    .filter((t) => typeof t.raDeg === 'number' && Number.isFinite(t.raDeg) && typeof t.decDeg === 'number' && Number.isFinite(t.decDeg) && Math.abs(t.decDeg) <= 90)
    .slice(0, MAX_ANALYSIS_TARGETS)
    .map((t) => ({ name: typeof t.name === 'string' ? t.name : '', raDeg: t.raDeg as number, decDeg: t.decDeg as number }));
}

/**
 * Starts the response's analysis (frame-analysis.md §6): the execution named after the response id (a duplicate
 * start is a no-op), then `submitted → analyzing` (the task does the same; whichever comes first). Never throws:
 * a failure leaves the response `submitted`, and submitting again (or an admin's re-run) starts it.
 */
async function startAnalysis(deps: ResponsesDeps, r: StoredResponse): Promise<ResponseStatus> {
  const name = r.analysisExecution ?? executionName(r.requestId, r.id, 1);
  try {
    const outcome = await deps.analysis.start(name, { requestId: r.requestId, responseId: r.id, ...(r.photometryCase ? { photometry: true } : {}) });
    if (outcome === 'unconfigured') return 'submitted';
    count('event', 'responses.analysis-started', outcome);
  } catch (err) {
    console.error('responses: submitted; analysis not started', { error: err instanceof Error ? err.name : 'Error' });
    return 'submitted';
  }
  try {
    await deps.db.send(
      new UpdateCommand({
        TableName: deps.tables.responses,
        Key: { pk: r.pk, sk: r.sk },
        UpdateExpression: 'SET #s = :analyzing, updatedAt = :at',
        ConditionExpression: '#s = :submitted',
        ExpressionAttributeNames: { '#s': 'status' },
        ExpressionAttributeValues: { ':analyzing': 'analyzing', ':submitted': 'submitted', ':at': now(deps) },
      }),
    );
  } catch (err) {
    if (!isCancelled(err)) throw err;
  }
  return ((await getResponse(deps, r.requestId, r.id)) ?? r).status;
}

/**
 * Submits (§4): refused without the license, while uploads are in progress, with no files, or while a zip holds
 * executables or extreme compression (canSubmit, on the stored inspection). Sets `submitted` and counts it on the
 * commitment, in one transaction; files are frozen from then on. Then the researcher is emailed and the analysis
 * starts (frame-analysis.md §6). Submitting a `submitted` response again only starts its analysis (a start that
 * failed); no second email, no second count.
 */
async function submit(deps: ResponsesDeps, principal: Principal, id: string | undefined): Promise<Result> {
  const r = await loadOwn(deps, principal, id);
  if (r.status === 'submitted') {
    const status = await startAnalysis(deps, r);
    return json(200, { response: ownerView({ ...r, status }), analysisStarted: status !== 'submitted' });
  }
  if (!isEditable(r.status)) throw new HttpError(409, 'already_submitted', 'This response has already been submitted.');
  const files = await filesOf(deps, r);
  const check = canSubmitNow(r, files);
  if (!check.ok) throw new DetailedError(409, 'cannot_submit', 'This response cannot be submitted yet.', { reasons: check.reasons });
  if (!canTransition(r.status, 'submitted')) throw conflict();

  const iso = now(deps);
  const commitKey = { pk: reqPk(r.requestId), sk: COMMIT_PREFIX + r.observerSub };
  const commitment = await getItem(deps, deps.tables.requests, commitKey);
  const request = await getRequest(deps, r.requestId);
  const targets = analysisTargets(request);
  const photometryCase = request ? photometryCaseOf(request.data) : undefined;
  const execution = executionName(r.requestId, r.id, 1);
  const items: TransactItem[] = [
    {
      Update: {
        TableName: deps.tables.responses,
        Key: { pk: r.pk, sk: r.sk },
        UpdateExpression:
          `SET #s = :submitted, submittedAt = :at, updatedAt = :at, analysisTargets = :targets, analysisRuns = :one, analysisExecution = :execution${photometryCase ? ', photometryCase = :pc' : ''}`,
        ConditionExpression: '#s = :licensed AND uploads = :zero AND fileCount = :n',
        ExpressionAttributeNames: { '#s': 'status' },
        ExpressionAttributeValues: {
          ':submitted': 'submitted', ':licensed': 'licensed', ':at': iso, ':zero': 0, ':n': files.length, ':targets': targets, ':one': 1,
          ':execution': execution, ...(photometryCase ? { ':pc': photometryCase } : {}),
        },
      },
    },
  ];
  if (commitment) {
    items.push({
      Update: {
        TableName: deps.tables.requests,
        Key: commitKey,
        UpdateExpression: 'SET responses = if_not_exists(responses, :zero) + :one',
        ConditionExpression: 'attribute_exists(sk)',
        ExpressionAttributeValues: { ':zero': 0, ':one': 1 },
      },
    });
  }
  try {
    await transact(deps, items);
  } catch (err) {
    if (isCancelled(err)) throw conflict();
    throw err;
  }
  count('event', 'responses.submitted');
  await notify(deps, 'researcher', r, submittedEmail({ siteOrigin: deps.mailer.siteOrigin, responseId: responseIdOf(r) }), false);
  const fresh: StoredResponse = {
    ...r, status: 'submitted', submittedAt: iso, updatedAt: iso, analysisTargets: targets, analysisRuns: 1, analysisExecution: execution,
    ...(photometryCase ? { photometryCase } : {}),
  };
  const status = await startAnalysis(deps, fresh);
  return json(200, { response: ownerView({ ...fresh, status }), analysisStarted: status !== 'submitted' });
}

// ------------------------------------------------------------ researcher: received

async function markReceived(deps: ResponsesDeps, principal: Principal, id: string | undefined): Promise<Result> {
  const { requestId, key } = parseResponseId(id);
  const r = await getResponse(deps, requestId, key);
  const request = r && visibleToResearcher(r) ? await getRequest(deps, requestId) : undefined;
  if (!r || !request || request.ownerSub !== principal.sub) throw notFound();
  if (r.receivedAt) return json(200, { response: researcherView(r) });
  const iso = now(deps);
  try {
    await deps.db.send(
      new UpdateCommand({
        TableName: deps.tables.responses,
        Key: { pk: r.pk, sk: r.sk },
        UpdateExpression: 'SET receivedAt = :at',
        ConditionExpression: 'attribute_exists(submittedAt) AND attribute_not_exists(receivedAt)',
        ExpressionAttributeValues: { ':at': iso },
      }),
    );
  } catch (err) {
    if (!isCancelled(err)) throw err;
    return json(200, { response: researcherView((await getResponse(deps, requestId, key)) ?? r) });
  }
  count('event', 'responses.received');
  return json(200, { response: researcherView({ ...r, receivedAt: iso }) });
}

// ------------------------------------------------------------ analysis (frame-analysis.md §3, §7, §8)

/** Rows per page of GET /api/responses/{id}/analysis. */
export const ANALYSIS_PAGE = 100;
/** DynamoDB reads per call of GET /api/responses/{id}/analysis. */
const MAX_ANALYSIS_READS = 10;
/** `type=`: a frame type, or `unknown` (rows whose type was not decided, e.g. files that could not be read). */
const ANALYSIS_TYPES: readonly string[] = [...FRAME_TYPES, 'unknown'];
const ANALYSIS_SK = /^ANALYSIS#[0-9a-f-]{36}#[0-9a-f-]{36}#\d{6}#\d{4}$/;

const badCursor = () => invalid({ cursor: 'invalid' });

function encodeCursor(sk: string): string {
  return Buffer.from(sk, 'utf8').toString('base64url');
}

/** A cursor is the last row's sort key, which must belong to this response. */
function decodeCursor(raw: string, key: string): string {
  if (raw.length > 200 || !/^[A-Za-z0-9_-]+$/.test(raw)) throw badCursor();
  const sk = Buffer.from(raw, 'base64url').toString('utf8');
  if (!sk.startsWith(analysisPrefix(key)) || !ANALYSIS_SK.test(sk)) throw badCursor();
  return sk;
}

/** The row as the analyze task wrote it; a row that cannot be parsed is left out (never happens in practice). */
function parsedRow(item: Raw): unknown {
  try {
    return typeof item.row === 'string' ? (JSON.parse(item.row) as unknown) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * GET /api/responses/{id}/analysis?type=&cursor= (frame-analysis.md §7): the rows of the results table, for the
 * observer who owns the response and the request's owner once it is submitted; anyone else 404 (403 without
 * either permission). Paged in sort-key order (file, then unit and row), `ANALYSIS_PAGE` rows at most, optionally
 * one frame type; with the response's status and progress so a page can poll while it is analyzing.
 */
async function listAnalysis(deps: ResponsesDeps, principal: Principal, id: string | undefined, query: Record<string, string | undefined>): Promise<Result> {
  if (!principal.has(OBSERVER) && !principal.has(REQUESTS_CREATE)) throw forbidden();
  const { r } = await partyOf(deps, principal, id);
  for (const k of Object.keys(query)) if (!['type', 'cursor'].includes(k)) throw invalid({ [k]: 'unknown' });
  const type = query.type || undefined;
  if (type !== undefined && !ANALYSIS_TYPES.includes(type)) throw invalid({ type: 'invalid' });
  const after = query.cursor ? decodeCursor(query.cursor, r.id) : undefined;
  const rows: unknown[] = [];
  let start: Raw | undefined = after ? { pk: r.pk, sk: after } : undefined;
  let last: string | undefined;
  // A type filter applies after DynamoDB's page limit, so read on until a page is full or the rows end, within a
  // few reads per call (the cursor carries on from where the last read stopped).
  let reads = 0;
  do {
    reads += 1;
    const out = (await deps.db.send(
      new QueryCommand({
        TableName: deps.tables.responses,
        KeyConditionExpression: 'pk = :pk AND begins_with(sk, :p)',
        ExpressionAttributeValues: { ':pk': r.pk, ':p': analysisPrefix(r.id), ...(type && type !== 'unknown' ? { ':t': type } : {}) },
        ...(type ? { FilterExpression: type === 'unknown' ? 'attribute_not_exists(#t)' : '#t = :t', ExpressionAttributeNames: { '#t': 'frameType' } } : {}),
        ExclusiveStartKey: start,
        Limit: ANALYSIS_PAGE - rows.length,
        ConsistentRead: true,
      }),
    )) as { Items?: Raw[]; LastEvaluatedKey?: Raw };
    for (const item of out.Items ?? []) {
      const row = parsedRow(item);
      if (row !== undefined) rows.push(row);
      last = String(item.sk);
    }
    start = out.LastEvaluatedKey;
    if (start && typeof start.sk === 'string') last = start.sk;
  } while (start && rows.length < ANALYSIS_PAGE && reads < MAX_ANALYSIS_READS);
  return json(200, {
    rows,
    cursor: start && last ? encodeCursor(last) : null,
    status: r.status,
    progress: r.analysisProgress ?? null,
  });
}

// ------------------------------------------------------------ photometry (photometry.md §3, §4; T-104)

/** Rows per page of GET /api/responses/{id}/photometry (a light curve is read whole: a few pages at most). */
export const PHOTOMETRY_PAGE = 1000;
const MAX_PHOTOMETRY_READS = 10;
const PHOT_SK = /^PHOT#[0-9a-f-]{36}#\d{2}#\d{6}$/;
const photPrefix = (key: string) => `PHOT#${key}#`;

function decodePhotCursor(raw: string, key: string): string {
  if (raw.length > 200 || !/^[A-Za-z0-9_-]+$/.test(raw)) throw badCursor();
  const sk = Buffer.from(raw, 'base64url').toString('utf8');
  if (!sk.startsWith(photPrefix(key)) || !PHOT_SK.test(sk)) throw badCursor();
  return sk;
}

/**
 * GET /api/responses/{id}/photometry?cursor= (photometry.md §4): the light curve for the observer who owns the
 * response and the request's owner once it is submitted; anyone else 404 (403 without either permission). The rows
 * of the current analysis run in key order (series, then time), `PHOTOMETRY_PAGE` at most; with the status,
 * progress and summary, the comparison-star sources' credit lines, and each series's coverage of the request's
 * windows. The AAVSO export is made by the observer's browser from these rows and their own profile
 * (shared/photometry/results.ts aavsoExtended): this function never reads the observer's profile.
 */
async function getPhotometry(deps: ResponsesDeps, principal: Principal, id: string | undefined, query: Record<string, string | undefined>): Promise<Result> {
  if (!principal.has(OBSERVER) && !principal.has(REQUESTS_CREATE)) throw forbidden();
  const { r, request } = await partyOf(deps, principal, id);
  for (const k of Object.keys(query)) if (k !== 'cursor') throw invalid({ [k]: 'unknown' });
  const view = photometryView(r);
  if (!view) throw new HttpError(404, 'no_photometry', 'This response has no photometry.');
  const run = r.photometryRun;
  const current = view.status !== null && run !== undefined;
  const rows: PhotometryRow[] = [];
  let start: Raw | undefined = query.cursor ? { pk: r.pk, sk: decodePhotCursor(query.cursor, r.id) } : undefined;
  let last: string | undefined;
  let reads = 0;
  if (current) {
    do {
      reads += 1;
      const out = (await deps.db.send(
        new QueryCommand({
          TableName: deps.tables.responses,
          KeyConditionExpression: 'pk = :pk AND begins_with(sk, :p)',
          FilterExpression: '#run = :run',
          ExpressionAttributeNames: { '#run': 'run' },
          ExpressionAttributeValues: { ':pk': r.pk, ':p': photPrefix(r.id), ':run': run },
          ExclusiveStartKey: start,
          Limit: PHOTOMETRY_PAGE - rows.length,
          ConsistentRead: true,
        }),
      )) as { Items?: Raw[]; LastEvaluatedKey?: Raw };
      for (const item of out.Items ?? []) {
        const row = parsedRow(item);
        if (row !== undefined) rows.push(row as PhotometryRow);
        last = String(item.sk);
      }
      start = out.LastEvaluatedKey;
      if (start && typeof start.sk === 'string') last = start.sk;
    } while (start && rows.length < PHOTOMETRY_PAGE && reads < MAX_PHOTOMETRY_READS);
  }
  const summary = view.summary as PhotometrySummary | null;
  const time = request.data.time;
  const windows = time?.mode === 'windows' ? time.windows : [];
  return json(200, {
    case: view.case,
    status: view.status,
    progress: view.progress,
    summary,
    rows,
    cursor: current && start && last ? encodeCursor(last) : null,
    credits: comparisonCredits(summary?.comparisonSources ?? []),
    // Coverage from the rows of this page: complete when the light curve fits one page (cursor null).
    coverage: summary && !start ? summary.series.map((s) => ({ series: s.index, windows: windowCoverage(rows, s.index, windows) })) : null,
  });
}

/** An admin re-runs this many analyses of one response at most (the execution name's suffix). */
const MAX_ANALYSIS_RUNS = 20;
/** Statuses an admin may re-run the analysis from: it failed, or it never started. */
const RERUNNABLE: readonly ResponseStatus[] = ['analysis-failed', 'submitted'];

/**
 * POST /api/responses/{id}/analysis/rerun (requests:moderate; frame-analysis.md §8): a failed analysis (or one that
 * never started) runs again in a new execution, `<id>.r<n>`. The response becomes `analyzing` in one transaction
 * with the audit entry; then the execution starts. If it cannot start, the status goes back and the call fails.
 * The task skips files that already have rows, so only the missing ones are analyzed, unless `reanalyzeAll` is true:
 * then the response's `ANALYSIS#` rows are deleted first (after the status change and its audit entry, which records it).
 */
async function rerunAnalysis(deps: ResponsesDeps, principal: Principal, id: string | undefined, body: Raw): Promise<Result> {
  const reason = readReason(body);
  for (const k of Object.keys(body)) if (k !== 'reason' && k !== 'reanalyzeAll') throw invalid({ [k]: 'unknown' });
  if (body.reanalyzeAll !== undefined && typeof body.reanalyzeAll !== 'boolean') throw invalid({ reanalyzeAll: 'invalid' });
  const reanalyzeAll = body.reanalyzeAll === true;
  const { requestId, key } = parseResponseId(id);
  const r = await getResponse(deps, requestId, key);
  if (!r) throw notFound();
  if (!RERUNNABLE.includes(r.status)) throw new HttpError(409, 'wrong_status', `A ${r.status} response's analysis cannot be re-run.`);
  if (!deps.analysis.configured) throw new HttpError(409, 'analysis_unavailable', 'Frame analysis is not set up.');
  const run = (r.analysisRuns ?? 1) + 1;
  if (run > MAX_ANALYSIS_RUNS) throw new HttpError(409, 'too_many_runs', 'This response\'s analysis has been re-run too many times.');
  const execution = executionName(r.requestId, r.id, run);
  const iso = now(deps);
  try {
    await transact(deps, [
      {
        Update: {
          TableName: deps.tables.responses,
          Key: { pk: r.pk, sk: r.sk },
          UpdateExpression:
            'SET #s = :analyzing, analysisRuns = :run, analysisExecution = :execution, analysisStartedAt = :at, updatedAt = :at ' +
            'REMOVE analysisReport, photometryStatus, photometrySummary, photometryProgress, photometryStartedAt, photometryAt',
          ConditionExpression: '#s = :was',
          ExpressionAttributeNames: { '#s': 'status' },
          ExpressionAttributeValues: { ':analyzing': 'analyzing', ':run': run, ':execution': execution, ':at': iso, ':was': r.status },
        },
      },
      auditPut(
        deps.tables.authz,
        {
          actorSub: principal.sub,
          action: 'response.analysis.rerun',
          target: `${reqPk(r.requestId)}#${respSk(r.id)}`,
          targetSub: r.observerSub,
          before: { status: r.status, runs: r.analysisRuns ?? 1 },
          after: { status: 'analyzing', runs: run, reason, ...(reanalyzeAll ? { reanalyzeAll: true } : {}) },
        },
        deps.clock(),
      ),
    ]);
  } catch (err) {
    if (isCancelled(err)) throw conflict();
    throw err;
  }
  if (reanalyzeAll) {
    // Without rows the task analyzes every file again; the status is `analyzing` now, so nothing reads them meanwhile.
    for (const row of await itemsWithPrefix(purgeDeps(deps), r.requestId, analysisPrefix(r.id))) await take(purgeDeps(deps), row);
  }
  try {
    await deps.analysis.start(execution, { requestId: r.requestId, responseId: r.id, ...(r.photometryCase ? { photometry: true } : {}) });
  } catch (err) {
    console.error('responses: analysis re-run not started', { error: err instanceof Error ? err.name : 'Error' });
    try {
      await deps.db.send(
        new UpdateCommand({
          TableName: deps.tables.responses,
          Key: { pk: r.pk, sk: r.sk },
          UpdateExpression: 'SET #s = :was, updatedAt = :at',
          ConditionExpression: '#s = :analyzing AND analysisExecution = :execution',
          ExpressionAttributeNames: { '#s': 'status' },
          ExpressionAttributeValues: { ':was': r.status, ':analyzing': 'analyzing', ':execution': execution, ':at': now(deps) },
        }),
      );
    } catch (undo) {
      if (!isCancelled(undo)) throw undo;
    }
    throw new HttpError(503, 'analysis_not_started', 'The analysis could not be started. Try again.');
  }
  count('event', 'responses.analysis-rerun');
  return json(200, { response: sharedView((await getResponse(deps, requestId, key)) ?? r) });
}

// ------------------------------------------------------------ moderation (§5)

function readReason(body: Raw): string {
  const raw = body.reason;
  const reason = typeof raw === 'string' ? raw.trim() : '';
  if (!reason) throw invalid({ reason: 'required' });
  if (reason.length > MAX_REASON) throw invalid({ reason: 'too_long' });
  if (/[\u0000-\u0008\u000b-\u001f\u007f]/.test(reason)) throw invalid({ reason: 'invalid' });
  return reason;
}

/**
 * Removes a response's files for abuse (requests:moderate): the status becomes `removed` with the reason, in one
 * transaction with the audit entry; then the files and reservations are deleted and released. The record stays.
 * Running it again on a removed response only finishes deleting (no second entry).
 */
async function moderate(deps: ResponsesDeps, principal: Principal, id: string | undefined, body: Raw): Promise<Result> {
  const reason = readReason(body);
  const { requestId, key } = parseResponseId(id);
  const r = await getResponse(deps, requestId, key);
  if (!r) throw notFound();
  const iso = now(deps);
  let next = r;
  if (r.status !== 'removed') {
    if (!canTransition(r.status, 'removed')) throw new HttpError(409, 'wrong_status', `A ${r.status} response cannot be removed.`);
    // A running analysis (or archive) stops first (frame-analysis.md §8): nothing reads the files once they go.
    if (r.analysisExecution) {
      try {
        await deps.analysis.stop(r.analysisExecution);
      } catch (err) {
        console.error('responses: analysis not stopped; nothing removed', { error: err instanceof Error ? err.name : 'Error' });
        throw new HttpError(503, 'analysis_running', 'The analysis of this response could not be stopped. Try again.');
      }
    }
    const removal = { reason, at: iso };
    try {
      await transact(deps, [
        {
          Update: {
            TableName: deps.tables.responses,
            Key: { pk: r.pk, sk: r.sk },
            UpdateExpression: 'SET #s = :removed, removal = :removal, updatedAt = :at',
            ConditionExpression: '#s = :was',
            ExpressionAttributeNames: { '#s': 'status' },
            ExpressionAttributeValues: { ':removed': 'removed', ':removal': removal, ':at': iso, ':was': r.status },
          },
        },
        auditPut(
          deps.tables.authz,
          {
            actorSub: principal.sub,
            action: 'response.remove',
            target: `${reqPk(r.requestId)}#${respSk(r.id)}`,
            targetSub: r.observerSub,
            before: { status: r.status, files: r.fileCount, bytes: r.bytes },
            after: { status: 'removed', reason },
          },
          deps.clock(),
        ),
      ]);
    } catch (err) {
      if (isCancelled(err)) throw conflict();
      throw err;
    }
    next = { ...r, status: 'removed', removal, updatedAt: iso };
    count('event', 'responses.removed');
  }
  const purged = await purgeFiles(purgeDeps(deps), targetOf(r), { quota: true, response: true });
  const fresh = (await getResponse(deps, requestId, key)) ?? next;
  return json(200, { response: sharedView(fresh), deletedFiles: purged.files, releasedUploads: purged.uploads });
}

// ------------------------------------------------------------ comments and notifications (§7)

/** The text's limit, as a response note. */
export const MAX_COMMENT = 4000;
/** An author may delete their own comment this long after posting. */
export const COMMENT_DELETE_WINDOW_MS = 15 * 60 * 1000;
/** At most one comment email per response per recipient in this time. */
export const NOTIFY_INTERVAL_MS = 60 * 60 * 1000;
/** A thread's size, so two parties cannot grow an item collection without bound. */
const MAX_COMMENTS = 500;

type Party = 'observer' | 'researcher';
const NOTIFIED_FIELD: Record<Party, string> = { observer: 'notifiedObserverAt', researcher: 'notifiedResearcherAt' };

interface StoredComment {
  pk: string;
  sk: string;
  id: string;
  responseId: string;
  authorSub: string;
  role: Party;
  text: string;
  createdAt: string;
}

const pad = (ms: number) => String(ms).padStart(13, '0');
const commentId = (ms: number, uuid: string) => `${pad(ms)}-${uuid}`;
const COMMENT_ID = /^(\d{13})-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
const commentKey = (key: string, cid: string) => {
  const m = COMMENT_ID.exec(cid);
  if (!m) throw new HttpError(404, 'not_found', 'No such comment.');
  return `${commentPrefix(key)}${m[1]}#${m[2]}`;
};

const commentView = (c: StoredComment, sub: string): Raw => ({
  id: commentId(Date.parse(c.createdAt), c.id),
  role: c.role,
  mine: c.authorSub === sub,
  text: c.text,
  createdAt: c.createdAt,
});

/**
 * Who the caller is on this response: its observer (observer permission), the request's owner (requests:create),
 * or nobody (404, exactly like a missing response). Comments exist only once the response is submitted.
 */
async function partyOf(deps: ResponsesDeps, principal: Principal, id: string | undefined): Promise<{ r: StoredResponse; role: Party; request: StoredRequest }> {
  const { requestId, key } = parseResponseId(id);
  const r = await getResponse(deps, requestId, key);
  if (!r) throw notFound();
  const request = await getRequest(deps, requestId);
  if (!request) throw notFound();
  if (principal.has(OBSERVER) && r.observerSub === principal.sub) return { r, role: 'observer', request };
  if (principal.has(REQUESTS_CREATE) && request.ownerSub === principal.sub && visibleToResearcher(r)) return { r, role: 'researcher', request };
  throw notFound();
}

async function loadComments(deps: ResponsesDeps, r: StoredResponse): Promise<StoredComment[]> {
  return (await itemsWithPrefix(purgeDeps(deps), r.requestId, commentPrefix(r.id))) as unknown as StoredComment[];
}

async function listComments(deps: ResponsesDeps, principal: Principal, id: string | undefined): Promise<Result> {
  if (!principal.has(OBSERVER) && !principal.has(REQUESTS_CREATE)) throw forbidden();
  const { r } = await partyOf(deps, principal, id);
  const comments = await loadComments(deps, r);
  return json(200, { comments: comments.map((c) => commentView(c, principal.sub)) });
}

async function postComment(deps: ResponsesDeps, principal: Principal, id: string | undefined, body: Raw): Promise<Result> {
  if (!principal.has(OBSERVER) && !principal.has(REQUESTS_CREATE)) throw forbidden();
  const { r, role, request } = await partyOf(deps, principal, id);
  for (const k of Object.keys(body)) if (k !== 'text') throw invalid({ [k]: 'unknown' });
  const text = cleanText(body.text, MAX_COMMENT, true);
  if (!text.ok) throw invalid({ text: text.errors.text ?? 'invalid' });
  if (r.status === 'removed') throw new HttpError(409, 'removed', 'This response was removed; it takes no more comments.');
  if (!r.submittedAt) throw new HttpError(409, 'not_submitted', 'Comments start once the response is submitted.');
  if ((await loadComments(deps, r)).length >= MAX_COMMENTS) throw new HttpError(409, 'thread_full', 'This thread has reached its comment limit.');

  const ms = deps.clock();
  const uuid = deps.newId();
  const item: StoredComment = {
    pk: r.pk, sk: `${commentPrefix(r.id)}${pad(ms)}#${uuid}`, id: uuid, responseId: r.id, authorSub: principal.sub, role,
    text: text.value, createdAt: new Date(ms).toISOString(),
  };
  await deps.db.send(new PutCommand({ TableName: deps.tables.responses, Item: plain(item) as unknown as Raw, ConditionExpression: 'attribute_not_exists(pk)' }));
  count('event', 'responses.comment');
  // The other party hears of it (a link only), at most once an hour; the comment is saved either way.
  await notify(deps, role === 'observer' ? 'researcher' : 'observer', r, commentEmail({ siteOrigin: deps.mailer.siteOrigin, responseId: responseIdOf(r) }), true, request);
  return json(201, { comment: commentView(item, principal.sub) });
}

async function deleteComment(deps: ResponsesDeps, principal: Principal, id: string | undefined, cid: string | undefined): Promise<Result> {
  const moderator = principal.has(REQUESTS_MODERATE);
  if (!principal.has(OBSERVER) && !principal.has(REQUESTS_CREATE) && !moderator) throw forbidden();
  const { requestId, key } = parseResponseId(id);
  const sk = commentKey(key, cid ?? '');
  const r = await getResponse(deps, requestId, key);
  const comment = r && ((await getItem(deps, deps.tables.responses, { pk: reqPk(requestId), sk })) as StoredComment | undefined);
  if (!r || !comment) throw notFound();
  const own = comment.authorSub === principal.sub;
  const withinWindow = deps.clock() - Date.parse(comment.createdAt) <= COMMENT_DELETE_WINDOW_MS;
  if (own && withinWindow) {
    await deps.db.send(new DeleteCommand({ TableName: deps.tables.responses, Key: { pk: comment.pk, sk } }));
    return json(200, { deleted: true });
  }
  if (moderator) {
    // Any comment, any time, audited in the same transaction (the text itself is not copied into the audit entry).
    await transact(deps, [
      { Delete: { TableName: deps.tables.responses, Key: { pk: comment.pk, sk } } },
      auditPut(
        deps.tables.authz,
        {
          actorSub: principal.sub,
          action: 'response.comment.delete',
          target: `${reqPk(requestId)}#${sk}`,
          targetSub: comment.authorSub,
          before: { role: comment.role },
          after: { deleted: true },
        },
        deps.clock(),
      ),
    ]);
    count('event', 'responses.comment_removed');
    return json(200, { deleted: true });
  }
  if (!own) {
    // A party may only delete their own; anyone else is not a party at all.
    await partyOf(deps, principal, id);
    throw forbidden();
  }
  throw new HttpError(403, 'window_closed', 'A comment can only be deleted within 15 minutes of posting.');
}

/**
 * Emails a party (their profile address), never failing the request: the submission or comment is already saved.
 * `limited` claims the per-recipient hour first (a conditional update on the response item, so concurrent comments
 * send one email). The email holds a link only; errors are logged by name alone.
 */
async function notify(deps: ResponsesDeps, to: Party, r: StoredResponse, email: { subject: string; text: string }, limited: boolean, known?: StoredRequest): Promise<void> {
  try {
    if (limited) {
      const field = NOTIFIED_FIELD[to];
      try {
        await deps.db.send(
          new UpdateCommand({
            TableName: deps.tables.responses,
            Key: { pk: r.pk, sk: r.sk },
            UpdateExpression: 'SET #f = :now',
            ConditionExpression: 'attribute_exists(sk) AND (attribute_not_exists(#f) OR #f <= :cutoff)',
            ExpressionAttributeNames: { '#f': field },
            ExpressionAttributeValues: { ':now': now(deps), ':cutoff': new Date(deps.clock() - NOTIFY_INTERVAL_MS).toISOString() },
          }),
        );
      } catch (err) {
        if (isCancelled(err)) return;
        throw err;
      }
    }
    const sub = to === 'observer' ? r.observerSub : (known ?? (await getRequest(deps, r.requestId)))?.ownerSub;
    const out = sub ? ((await deps.db.send(new GetCommand({ TableName: deps.tables.profile, Key: { sub } }))) as { Item?: Raw }) : {};
    const address = out.Item?.email;
    if (typeof address !== 'string' || !address) throw new Error('NoEmailAddress');
    await sendEmail(deps.mailer, address, email);
  } catch (err) {
    console.error('responses: saved; notification email not sent', { error: err instanceof Error ? err.name : 'Error' });
  }
}

// ------------------------------------------------------------ routes

type RouteBody = Omit<AuthedRoute, 'auth' | 'flag' | 'require'>;
const observer = (r: RouteBody): AuthedRoute => ({ auth: OBSERVER, flag: 'responses', ...r });
const researcher = (r: RouteBody): AuthedRoute => ({ auth: REQUESTS_CREATE, flag: 'responses', ...r });
const moderator = (r: RouteBody): AuthedRoute => ({ auth: REQUESTS_MODERATE, flag: 'responses', ...r });

const pathParam = (event: APIGatewayProxyEventV2, name: string) => event.pathParameters?.[name];

export function responsesRoutes(deps: () => ResponsesDeps): Routes {
  const d = deps;
  return {
    'POST /api/requests/{id}/responses': observer({ handle: ({ principal, event, body }) => detailed(() => create(d(), principal, pathParam(event, 'id'), body)) }),
    'GET /api/requests/{id}/responses': researcher({ handle: ({ principal, event }) => listForRequest(d(), principal, pathParam(event, 'id')) }),
    'GET /api/responses/mine': observer({ handle: ({ principal }) => listMine(d(), principal) }),
    // Both parties; who sees what is decided in getOne.
    'GET /api/responses/{id}': { auth: 'authenticated', flag: 'responses', handle: ({ principal, event }) => getOne(d(), principal, pathParam(event, 'id')) },
    'PUT /api/responses/{id}': observer({ handle: ({ principal, event, body }) => detailed(() => update(d(), principal, pathParam(event, 'id'), body)) }),
    'DELETE /api/responses/{id}': observer({ body: false, handle: ({ principal, event }) => remove(d(), principal, pathParam(event, 'id')) }),
    'POST /api/responses/{id}/license': observer({ handle: ({ principal, event, body }) => detailed(() => acceptLicense(d(), principal, pathParam(event, 'id'), body)) }),
    'POST /api/responses/{id}/uploads': observer({ handle: ({ principal, event, body }) => detailed(() => startUpload(d(), principal, pathParam(event, 'id'), body)) }),
    'POST /api/responses/{id}/uploads/{uid}/parts': observer({
      handle: ({ principal, event, body }) => detailed(() => partUrls(d(), principal, pathParam(event, 'id'), pathParam(event, 'uid'), body)),
    }),
    'GET /api/responses/{id}/uploads/{uid}/parts': observer({ handle: ({ principal, event }) => listParts(d(), principal, pathParam(event, 'id'), pathParam(event, 'uid')) }),
    'POST /api/responses/{id}/uploads/{uid}/complete': observer({
      // 10 000 parts' ETags are well above the default 8 KiB.
      maxBodyBytes: 1024 * 1024,
      handle: ({ principal, event, body }) => detailed(() => completeUpload(d(), principal, pathParam(event, 'id'), pathParam(event, 'uid'), body)),
    }),
    'DELETE /api/responses/{id}/uploads/{uid}': observer({ body: false, handle: ({ principal, event }) => abortUpload(d(), principal, pathParam(event, 'id'), pathParam(event, 'uid')) }),
    'DELETE /api/responses/{id}/files/{fid}': observer({ body: false, handle: ({ principal, event }) => deleteOneFile(d(), principal, pathParam(event, 'id'), pathParam(event, 'fid')) }),
    'POST /api/responses/{id}/files/{fid}/inspect': observer({ body: false, handle: ({ principal, event }) => recheckFile(d(), principal, pathParam(event, 'id'), pathParam(event, 'fid')) }),
    'POST /api/responses/{id}/submit': observer({ body: false, handle: ({ principal, event }) => detailed(() => submit(d(), principal, pathParam(event, 'id'))) }),
    'POST /api/responses/{id}/received': researcher({ body: false, handle: ({ principal, event }) => markReceived(d(), principal, pathParam(event, 'id')) }),
    // Both parties (and admins deleting): who may do what is decided in code.
    'GET /api/responses/{id}/comments': { auth: 'authenticated', flag: 'responses', handle: ({ principal, event }) => listComments(d(), principal, pathParam(event, 'id')) },
    'POST /api/responses/{id}/comments': {
      auth: 'authenticated', flag: 'responses', maxBodyBytes: 32 * 1024,
      handle: ({ principal, event, body }) => detailed(() => postComment(d(), principal, pathParam(event, 'id'), body)),
    },
    'DELETE /api/responses/{id}/comments/{cid}': {
      auth: 'authenticated', flag: 'responses', body: false,
      handle: ({ principal, event }) => deleteComment(d(), principal, pathParam(event, 'id'), pathParam(event, 'cid')),
    },
    'GET /api/admin/requests/{id}/responses': moderator({ handle: ({ event }) => listForModeration(d(), pathParam(event, 'id')) }),
    'POST /api/responses/{id}/remove': moderator({ handle: ({ principal, event, body }) => detailed(() => moderate(d(), principal, pathParam(event, 'id'), body)) }),
    // Both parties; who may read is decided in code (frame-analysis.md §7).
    'GET /api/responses/{id}/analysis': {
      auth: 'authenticated', flag: 'responses',
      handle: ({ principal, event }) => detailed(() => listAnalysis(d(), principal, pathParam(event, 'id'), event.queryStringParameters ?? {})),
    },
    // Both parties; who may read is decided in code (photometry.md §4).
    'GET /api/responses/{id}/photometry': {
      auth: 'authenticated', flag: 'responses',
      handle: ({ principal, event }) => detailed(() => getPhotometry(d(), principal, pathParam(event, 'id'), event.queryStringParameters ?? {})),
    },
    'POST /api/responses/{id}/analysis/rerun': moderator({ handle: ({ principal, event, body }) => detailed(() => rerunAnalysis(d(), principal, pathParam(event, 'id'), body)) }),
  };
}

// ------------------------------------------------------------ wiring

/** Uploads carry no checksum the browser would have to compute: S3 checksums only when an operation requires one. */
export function s3Client(): S3Client {
  return new S3Client({ requestChecksumCalculation: 'WHEN_REQUIRED', responseChecksumValidation: 'WHEN_REQUIRED' });
}

let production: ResponsesDeps | undefined;

function productionDeps(): ResponsesDeps {
  if (!production) {
    const s3 = s3Client();
    production = {
      db: ddb,
      tables: {
        responses: config.responsesTable,
        requests: config.requestsTable,
        profile: config.profileTable,
        applications: config.applicationsTable,
        authz: config.authzTable,
      },
      s3,
      // Two calls so each command keeps its own input type.
      presign: (command, options) =>
        command instanceof PutObjectCommand ? getSignedUrl(s3, command, options) : getSignedUrl(s3, command, options),
      bucket: config.observationsBucket,
      mailer: { client: new SESv2Client({}), from: config.emailFrom, configurationSet: config.emailConfigurationSet, siteOrigin: config.siteOrigin },
      analysis: stepFunctionsRunner(new SFNClient({}), config.analysisStateMachineArn),
      clock: Date.now,
      newId: randomUUID,
    };
  }
  return production;
}

export const routes = responsesRoutes(productionDeps);
export const handler = api(routes);
