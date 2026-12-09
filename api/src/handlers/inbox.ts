// Contact form and admin Inbox (docs/design/contact-inbox.md §4, §5). Storage
// layout, rate limits and emails: lib/inbox.ts. Validation: shared/contact.ts.
//
// - POST /api/contact (public) and POST /api/contact/me (signed in, stores
//   senderSub): honeypot (200 with a fake ref, nothing stored), validation,
//   rate limits counted in the same transaction as the message (anonymous: per
//   source IP; signed in: per account), then the acknowledgement email and the
//   debounced operations notification. An email failure never loses a message.
// - Admin routes require `inbox:manage` (in the route map, and here in code via
//   `auth`); /api/admin/* also requires `admin` and MFA in the authorizer.
//   Every change is written in one transaction with its audit entry in
//   AuthzTable (action inbox.*, target MSG#<ref>, targetSub the sender when
//   signed in, so account erasure pseudonymizes it). Audit entries never carry
//   message text, notes, replies or email addresses.
// - Every route belongs to the `contact` flag.
import { randomUUID } from 'node:crypto';
import { SESv2Client } from '@aws-sdk/client-sesv2';
import { QueryCommand, type QueryCommandInput, type QueryCommandOutput, TransactWriteCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import { auditPut, type AuditEntry, type DocClient, type TransactItem } from '../lib/authz.ts';
import { config } from '../lib/config.ts';
import { HttpError, json, readJson, type Result } from '../lib/http.ts';
import {
  acknowledgementEmail,
  bucketUpdate,
  CLOSED_TTL_SECONDS,
  clientIp,
  dailySalt,
  errName,
  type InboxMail,
  ipBuckets,
  ipCode,
  META,
  msgPk,
  newRef,
  notifyNewMessage,
  type RateBucket,
  replySubject,
  sendEmail,
  type Sender,
  SPAM_TTL_SECONDS,
  userBuckets,
} from '../lib/inbox.ts';
import { api, type ApiOptions, type AuthedRoute, type Principal, type Routes } from '../lib/middleware.ts';
import { ddb } from '../lib/sessions.ts';
import { count } from '../lib/usage.ts';
import {
  canonicalIssueUrl,
  type ContactForm,
  HONEYPOT_FIELD,
  isRef,
  isTopic,
  LIMITS,
  type MessageStatus,
  normalizeText,
  PRIORITY_TOPICS,
  SETTABLE_STATUSES,
  STATUSES,
  validateContact,
} from '../../../shared/contact.ts';

export const INBOX_MANAGE = 'inbox:manage';

export interface InboxDeps {
  db: DocClient;
  tables: { inbox: string; authz: string };
  mail: InboxMail;
  /** `owner/name` of the repository issue links must point to. */
  repository: string;
  /** Milliseconds; Date.now in production. */
  clock: () => number;
  random?: (n: number) => Uint8Array;
}

type Item = Record<string, unknown>;

/** Contact bodies may hold a 5000-character message with escapes; the default 8 KB is too small. */
const MAX_BODY = 32_768;
const PAGE_DEFAULT = 25;
const PAGE_MAX = 100;
const MAX_REF_ATTEMPTS = 3;
const epochS = (ms: number) => Math.floor(ms / 1000);

function bad(code: string, message: string): never {
  throw new HttpError(400, code, message);
}

const isCancelled = (err: unknown) => err instanceof Error && err.name === 'TransactionCanceledException';

/** Per-item cancellation codes of a cancelled transaction (empty if unknown). */
function cancellationCodes(err: unknown): string[] {
  const reasons = (err as { CancellationReasons?: { Code?: string }[] }).CancellationReasons;
  return Array.isArray(reasons) ? reasons.map((r) => r?.Code ?? 'None') : [];
}

// ------------------------------------------------------------ submit (§4)

class FormError extends HttpError {
  readonly fields: Record<string, string>;
  constructor(fields: Record<string, string>) {
    super(400, 'invalid_message', 'Some fields need attention.');
    this.fields = fields;
  }
}

function honeypotFilled(body: Item): boolean {
  const value = body[HONEYPOT_FIELD];
  return value !== undefined && value !== null && value !== '' && value !== false;
}

async function submit(deps: InboxDeps, event: APIGatewayProxyEventV2, principal: Principal | undefined): Promise<Result> {
  const body = readJson(event, MAX_BODY);
  const random = deps.random;
  // A bot: answer as if stored, store and send nothing, count nothing against anyone.
  if (honeypotFilled(body)) return json(200, { ref: newRef(random) });

  const result = validateContact(body);
  if (!result.ok) throw new FormError(result.errors);
  const form = result.form;
  const now = deps.clock();

  let buckets: RateBucket[];
  if (principal) buckets = userBuckets(principal.sub, now);
  else buckets = ipBuckets(ipCode(clientIp(event), await dailySalt(deps.db, deps.tables.inbox, now, random)), now);

  const ref = await store(deps, form, buckets, principal?.sub, now);
  count('event', 'contact.sent', principal ? 'account' : 'anonymous');

  // After the message is safe: neither email may fail the request.
  try {
    await sendEmail(deps.mail, acknowledgementEmail(form.email, ref, deps.mail.replyTo));
  } catch (err) {
    console.error('inbox: acknowledgement not sent', { ref, error: errName(err) });
  }
  try {
    await notifyNewMessage(deps.db, deps.tables.inbox, deps.mail, form.topic, now);
  } catch (err) {
    console.error('inbox: notification not sent', { ref, error: errName(err) });
  }
  return json(200, { ref });
}

/** Stores the message and counts it in every bucket, in one transaction; 429 when a bucket is full. */
async function store(deps: InboxDeps, form: ContactForm, buckets: RateBucket[], senderSub: string | undefined, now: number): Promise<string> {
  const at = new Date(now).toISOString();
  for (let attempt = 1; ; attempt++) {
    const ref = newRef(deps.random);
    const item: Item = {
      pk: msgPk(ref),
      sk: META,
      id: ref,
      status: 'new',
      topic: form.topic,
      subject: form.subject,
      message: form.message,
      email: form.email,
      senderKind: senderSub ? 'account' : 'anonymous',
      createdAt: at,
      updatedAt: at,
    };
    if (form.name) item.name = form.name;
    if (form.details) item.details = form.details;
    if (senderSub) item.senderSub = senderSub;
    if (PRIORITY_TOPICS.includes(form.topic)) item.priority = true;
    try {
      await deps.db.send(
        new TransactWriteCommand({
          TransactItems: [
            ...buckets.map((b) => bucketUpdate(deps.tables.inbox, b, now)),
            { Put: { TableName: deps.tables.inbox, Item: item, ConditionExpression: 'attribute_not_exists(pk)' } },
          ],
        }),
      );
      return ref;
    } catch (err) {
      if (!isCancelled(err)) throw err;
      const codes = cancellationCodes(err);
      if (codes.slice(0, buckets.length).includes('ConditionalCheckFailed')) {
        throw new HttpError(429, 'rate_limited', 'You have sent several messages recently. Please wait a while before sending another.');
      }
      // The reference was taken (or a conflicting write): try another one.
      if (codes[buckets.length] === 'ConditionalCheckFailed' && attempt < MAX_REF_ATTEMPTS) continue;
      throw err;
    }
  }
}

// ------------------------------------------------------------ admin: reading

function refParam(event: APIGatewayProxyEventV2): string {
  const id = event.pathParameters?.id;
  if (!isRef(id)) bad('invalid_id', 'That is not a message reference.');
  return id;
}

/** META and replies of one message (strongly consistent), or 404. */
async function load(deps: InboxDeps, ref: string): Promise<{ meta: Item; replies: Item[] }> {
  const items = await queryAll(deps.db, {
    TableName: deps.tables.inbox,
    KeyConditionExpression: 'pk = :pk',
    ExpressionAttributeValues: { ':pk': msgPk(ref) },
    ConsistentRead: true,
  });
  const meta = items.find((i) => i.sk === META);
  if (!meta) throw new HttpError(404, 'not_found', 'There is no such message.');
  const replies = items.filter((i) => String(i.sk).startsWith('REPLY#')).sort((a, b) => String(a.sk).localeCompare(String(b.sk)));
  return { meta, replies };
}

async function queryAll(db: DocClient, input: Omit<QueryCommandInput, 'ExclusiveStartKey'>): Promise<Item[]> {
  const items: Item[] = [];
  let start: Item | undefined;
  do {
    const page = await db.send(new QueryCommand({ ...input, ExclusiveStartKey: start }));
    items.push(...((page.Items ?? []) as Item[]));
    start = page.LastEvaluatedKey;
  } while (start);
  return items;
}

const orNull = (v: unknown) => (v === undefined ? null : v);

function messageView(meta: Item, replies: Item[], principal: Principal) {
  return {
    id: meta.id,
    status: meta.status,
    topic: meta.topic,
    priority: meta.priority === true,
    subject: meta.subject,
    message: meta.message,
    email: meta.email,
    name: orNull(meta.name),
    details: orNull(meta.details),
    sender: { kind: meta.senderKind, sub: orNull(meta.senderSub) },
    createdAt: meta.createdAt,
    updatedAt: meta.updatedAt,
    openedAt: orNull(meta.openedAt),
    closedAt: orNull(meta.closedAt),
    notes: orNull(meta.notes),
    issueUrl: orNull(meta.issueUrl),
    /** When retention deletes it (closed or spam), ISO time. */
    expiresAt: typeof meta.ttl === 'number' ? new Date(meta.ttl * 1000).toISOString() : null,
    replies: replies.map((r) => replyView(r, principal)),
  };
}

function replyView(r: Item, principal: Principal) {
  return { id: String(r.sk).slice('REPLY#'.length), at: r.at, authorSub: r.authorSub, mine: r.authorSub === principal.sub, subject: r.subject, body: r.body, state: r.state };
}

/** The audit entry of a change to one message. */
function audit(principal: Principal, meta: Item, action: string, before?: unknown, after?: unknown): AuditEntry {
  const entry: AuditEntry = { actorSub: principal.sub, action, target: String(meta.pk) };
  if (typeof meta.senderSub === 'string' && meta.senderSub) entry.targetSub = meta.senderSub;
  if (before !== undefined) entry.before = before;
  if (after !== undefined) entry.after = after;
  return entry;
}

/** Writes `items` and the audit entry in one transaction; a lost condition means someone else changed it. */
async function writeAudited(deps: InboxDeps, items: TransactItem[], entry: AuditEntry, now: number): Promise<void> {
  try {
    await deps.db.send(new TransactWriteCommand({ TransactItems: [...items, auditPut(deps.tables.authz, entry, now)] }));
  } catch (err) {
    if (isCancelled(err)) throw new HttpError(409, 'conflict', 'The message changed meanwhile (another admin?). Reload it and try again.');
    throw err;
  }
}

/** Conditional on the version of META the admin acted on (its updatedAt). */
function metaUpdate(deps: InboxDeps, meta: Item, set: Record<string, unknown>, remove: string[] = []): TransactItem {
  const names: Record<string, string> = { '#updatedAt': 'updatedAt' };
  const values: Record<string, unknown> = { ':seen': meta.updatedAt };
  const sets: string[] = [];
  for (const [k, v] of Object.entries(set)) {
    names[`#${k}`] = k;
    values[`:${k}`] = v;
    sets.push(`#${k} = :${k}`);
  }
  for (const k of remove) names[`#${k}`] = k;
  const expr = [`SET ${sets.join(', ')}`, remove.length ? `REMOVE ${remove.map((k) => `#${k}`).join(', ')}` : ''].filter(Boolean).join(' ');
  return {
    Update: {
      TableName: deps.tables.inbox,
      Key: { pk: meta.pk, sk: META },
      UpdateExpression: expr,
      ConditionExpression: '#updatedAt = :seen',
      ExpressionAttributeNames: names,
      ExpressionAttributeValues: values,
    },
  };
}

async function getMessage(deps: InboxDeps, principal: Principal, event: APIGatewayProxyEventV2): Promise<Result> {
  const ref = refParam(event);
  let { meta, replies } = await load(deps, ref);
  // §4: viewing a new message opens it.
  if (meta.status === 'new') {
    const now = deps.clock();
    const at = new Date(now).toISOString();
    try {
      await writeAudited(deps, [metaUpdate(deps, meta, { status: 'open', openedAt: at, updatedAt: at })], audit(principal, meta, 'inbox.open', { status: 'new' }, { status: 'open' }), now);
    } catch (err) {
      // Opened (or changed) by someone else meanwhile: show it as it is now.
      if (!(err instanceof HttpError && err.code === 'conflict')) throw err;
    }
    ({ meta, replies } = await load(deps, ref));
  }
  return json(200, messageView(meta, replies, principal));
}

// ------------------------------------------------------------ admin: list and count

const LIST_KEY_FIELDS = ['pk', 'sk', 'status', 'createdAt'];

interface ListCursor {
  /** The filter the cursor belongs to: `<status>|<topic>`. */
  f: string;
  /** Per status: the index key of the last item returned, or 'done'. Absent: from the start. */
  s: Record<string, Record<string, string> | 'done'>;
}

function decodeListCursor(raw: string, filter: string, statuses: readonly string[]): ListCursor {
  const invalid = () => bad('invalid_cursor', 'That cursor is not valid; start from the first page.');
  let c: unknown;
  try {
    c = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
  } catch {
    invalid();
  }
  if (!c || typeof c !== 'object') invalid();
  const { f, s } = c as Record<string, unknown>;
  if (f !== filter || !s || typeof s !== 'object' || Array.isArray(s)) invalid();
  const out: ListCursor = { f: filter, s: {} };
  for (const [status, state] of Object.entries(s as Record<string, unknown>)) {
    if (!statuses.includes(status)) invalid();
    if (state === 'done') {
      out.s[status] = 'done';
      continue;
    }
    if (!state || typeof state !== 'object' || Array.isArray(state)) invalid();
    const key = state as Record<string, unknown>;
    const names = Object.keys(key).sort();
    if (names.join() !== [...LIST_KEY_FIELDS].sort().join() || names.some((n) => typeof key[n] !== 'string')) invalid();
    if (key.status !== status || !isRef(String(key.pk).slice(4)) || !String(key.pk).startsWith('MSG#')) invalid();
    out.s[status] = key as Record<string, string>;
  }
  return out;
}

const listKey = (i: Item) => Object.fromEntries(LIST_KEY_FIELDS.map((n) => [n, String(i[n])]));
const newestFirst = (a: Item, b: Item) => String(b.createdAt).localeCompare(String(a.createdAt)) || String(b.pk).localeCompare(String(a.pk));

/**
 * Newest first across the statuses asked for: each status's index partition
 * is read in order (until `limit` matches or its end), the results merged, and
 * the first `limit` returned. The cursor remembers, per status, the last item
 * returned, so the next page carries on from there in every partition.
 */
async function listMessages(deps: InboxDeps, event: APIGatewayProxyEventV2): Promise<Result> {
  const q = event.queryStringParameters ?? {};
  const status = q.status ?? '';
  if (status && !(STATUSES as readonly string[]).includes(status)) bad('invalid_status', `status must be one of ${STATUSES.join(', ')}.`);
  const topic = q.topic ?? '';
  if (topic && !isTopic(topic)) bad('invalid_topic', 'That is not a topic.');
  let limit = PAGE_DEFAULT;
  if (q.limit !== undefined) {
    limit = Number(q.limit);
    if (!/^\d+$/.test(q.limit) || limit < 1 || limit > PAGE_MAX) bad('invalid_limit', `limit must be 1 to ${PAGE_MAX}.`);
  }
  const statuses: readonly string[] = status ? [status] : STATUSES;
  const filter = `${status}|${topic}`;
  const cursor = q.cursor ? decodeListCursor(q.cursor, filter, statuses) : { f: filter, s: {} };

  const candidates: { status: string; item: Item }[] = [];
  const exhausted = new Set<string>();
  for (const s of statuses) {
    const state = cursor.s[s];
    if (state === 'done') {
      exhausted.add(s);
      continue;
    }
    let start: Item | undefined = state;
    let found = 0;
    do {
      const page: QueryCommandOutput = await deps.db.send(
        new QueryCommand({
          TableName: deps.tables.inbox,
          IndexName: 'by-status',
          KeyConditionExpression: '#s = :s',
          ExpressionAttributeNames: { '#s': 'status', ...(topic ? { '#t': 'topic' } : {}) },
          ExpressionAttributeValues: { ':s': s, ...(topic ? { ':t': topic } : {}) },
          ...(topic ? { FilterExpression: '#t = :t' } : {}),
          ScanIndexForward: false,
          Limit: limit - found,
          ExclusiveStartKey: start,
        }),
      );
      for (const item of (page.Items ?? []) as Item[]) candidates.push({ status: s, item });
      found += page.Items?.length ?? 0;
      start = page.LastEvaluatedKey;
    } while (start && found < limit);
    if (!start) exhausted.add(s);
  }

  candidates.sort((a, b) => newestFirst(a.item, b.item));
  const taken = candidates.slice(0, limit);
  const next: ListCursor = { f: filter, s: { ...cursor.s } };
  for (const s of statuses) {
    if (next.s[s] === 'done') continue;
    const mine = taken.filter((c) => c.status === s);
    const all = candidates.filter((c) => c.status === s);
    if (exhausted.has(s) && mine.length === all.length) next.s[s] = 'done';
    else if (mine.length) next.s[s] = listKey(mine[mine.length - 1].item);
  }
  const more = statuses.some((s) => next.s[s] !== 'done');

  return json(200, {
    messages: taken.map(({ item }) => ({
      id: item.id,
      status: item.status,
      topic: item.topic,
      priority: item.priority === true,
      subject: item.subject,
      senderKind: item.senderKind,
      createdAt: item.createdAt,
    })),
    cursor: more ? Buffer.from(JSON.stringify(next)).toString('base64url') : null,
    newCount: await countNew(deps),
  });
}

async function countNew(deps: InboxDeps): Promise<number> {
  let total = 0;
  let start: Item | undefined;
  do {
    const page = await deps.db.send(
      new QueryCommand({
        TableName: deps.tables.inbox,
        IndexName: 'by-status',
        KeyConditionExpression: '#s = :s',
        ExpressionAttributeNames: { '#s': 'status' },
        ExpressionAttributeValues: { ':s': 'new' },
        Select: 'COUNT',
        ExclusiveStartKey: start,
      }),
    );
    total += page.Count ?? 0;
    start = page.LastEvaluatedKey;
  } while (start);
  return total;
}

// ------------------------------------------------------------ admin: changes

/** Optional multi-line text; null or '' clears it. Returns undefined when absent. */
function optionalText(body: Item, key: string, max: number): string | null | undefined {
  const raw = body[key];
  if (raw === undefined) return undefined;
  if (raw === null) return null;
  if (typeof raw !== 'string') bad(`invalid_${key}`, `${key} must be text.`);
  const value = normalizeText(raw);
  if (!value) return null;
  if (value.length > max) bad(`invalid_${key}`, `${key} must be at most ${max} characters.`);
  if (/[\u0000-\u0008\u000b-\u001f\u007f]/.test(value)) bad(`invalid_${key}`, `${key} contains characters that are not allowed.`);
  return value;
}

async function updateMessage(deps: InboxDeps, principal: Principal, event: APIGatewayProxyEventV2, body: Item): Promise<Result> {
  const ref = refParam(event);
  const status = body.status;
  if (status !== undefined && !SETTABLE_STATUSES.includes(status as MessageStatus)) {
    bad('invalid_status', `status must be one of ${SETTABLE_STATUSES.join(', ')}.`);
  }
  const notes = optionalText(body, 'notes', LIMITS.notes);
  if (status === undefined && notes === undefined) bad('nothing_to_change', 'Send a status, notes, or both.');

  const { meta, replies } = await load(deps, ref);
  const now = deps.clock();
  const at = new Date(now).toISOString();
  const set: Record<string, unknown> = { updatedAt: at };
  const remove: string[] = [];
  const before: Item = {};
  const after: Item = {};

  if (status !== undefined && status !== meta.status) {
    before.status = meta.status;
    after.status = status;
    set.status = status;
    if (meta.status === 'new') set.openedAt = at;
    // §5 retention: closed and spam messages expire; reopening keeps them.
    if (status === 'closed' || status === 'spam') {
      set.closedAt = at;
      set.ttl = epochS(now) + (status === 'spam' ? SPAM_TTL_SECONDS : CLOSED_TTL_SECONDS);
    } else {
      remove.push('closedAt', 'ttl');
    }
  }
  const oldNotes = typeof meta.notes === 'string' ? meta.notes : null;
  if (notes !== undefined && notes !== oldNotes) {
    // Whether notes changed, never what they say (the audit log outlives the message).
    before.notes = oldNotes === null ? 'none' : 'set';
    after.notes = notes === null ? 'none' : 'set';
    if (notes === null) remove.push('notes');
    else set.notes = notes;
  }
  if (Object.keys(after).length === 0) return json(200, messageView(meta, replies, principal));

  await writeAudited(deps, [metaUpdate(deps, meta, set, remove)], audit(principal, meta, 'inbox.update', before, after), now);
  const fresh = await load(deps, ref);
  return json(200, messageView(fresh.meta, fresh.replies, principal));
}

async function reply(deps: InboxDeps, principal: Principal, event: APIGatewayProxyEventV2): Promise<Result> {
  const ref = refParam(event);
  const body = readJson(event, MAX_BODY);
  const text = optionalText(body, 'body', LIMITS.reply);
  if (!text) bad('invalid_body', 'Write a reply.');
  if (!deps.mail.replyTo) {
    throw new HttpError(503, 'not_configured', 'Replies are not set up (no Reply-To address is configured). Nothing was sent.');
  }
  const { meta } = await load(deps, ref);
  if (meta.status === 'spam') throw new HttpError(409, 'spam', 'This message is marked as spam. Mark it open before replying.');

  const now = deps.clock();
  const at = new Date(now).toISOString();
  const sk = `REPLY#${at}#${randomUUID().slice(0, 8)}`;
  const subject = replySubject(String(meta.subject), ref);
  const item: Item = { pk: meta.pk, sk, at, authorSub: principal.sub, subject, body: text, state: 'sending' };
  // Recorded (and audited) before sending: an email must never go out unrecorded.
  await writeAudited(
    deps,
    [
      { Put: { TableName: deps.tables.inbox, Item: item, ConditionExpression: 'attribute_not_exists(pk)' } },
      metaUpdate(deps, meta, { updatedAt: at }),
    ],
    audit(principal, meta, 'inbox.reply', undefined, { reply: sk }),
    now,
  );

  let state = 'sent';
  try {
    await sendEmail(deps.mail, { to: String(meta.email), subject, text, replyTo: deps.mail.replyTo });
  } catch (err) {
    state = 'failed';
    console.error('inbox: reply not sent', { ref, error: errName(err) });
  }
  await deps.db.send(
    new UpdateCommand({
      TableName: deps.tables.inbox,
      Key: { pk: meta.pk, sk },
      UpdateExpression: 'SET #state = :state',
      ConditionExpression: 'attribute_exists(pk)',
      ExpressionAttributeNames: { '#state': 'state' },
      ExpressionAttributeValues: { ':state': state },
    }),
  );
  if (state === 'failed') {
    throw new HttpError(502, 'not_sent', 'The reply was saved but the email could not be sent. Try again later.');
  }
  count('event', 'inbox.replied');
  return json(201, { reply: replyView({ ...item, state }, principal), email: { to: meta.email, subject, text } });
}

async function setIssue(deps: InboxDeps, principal: Principal, event: APIGatewayProxyEventV2, body: Item): Promise<Result> {
  const ref = refParam(event);
  const url = canonicalIssueUrl(body.url, deps.repository);
  if (!url) bad('invalid_url', `The issue URL must look like https://github.com/${deps.repository}/issues/123.`);
  const { meta } = await load(deps, ref);
  if (meta.issueUrl !== url) {
    const now = deps.clock();
    const at = new Date(now).toISOString();
    await writeAudited(deps, [metaUpdate(deps, meta, { issueUrl: url, updatedAt: at })], audit(principal, meta, 'inbox.issue', { issueUrl: orNull(meta.issueUrl) }, { issueUrl: url }), now);
  }
  const fresh = await load(deps, ref);
  return json(200, messageView(fresh.meta, fresh.replies, principal));
}

// ------------------------------------------------------------ routes

/** A form error carries every field's problem, for the form to show beside each field. */
async function withFieldErrors(fn: () => Promise<Result>): Promise<Result> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof FormError) return json(400, { error: err.code, message: err.message, fields: err.fields });
    throw err;
  }
}

/** An admin route: `inbox:manage` (plus the authorizer's admin floor), flag `contact`. */
function adminRoute(handle: AuthedRoute['handle'], extra: Partial<AuthedRoute> = {}): AuthedRoute {
  return { auth: INBOX_MANAGE, flag: 'contact', ...extra, handle };
}

export function inboxRoutes(deps: () => InboxDeps): Routes {
  return {
    // Public: anyone, signed out (§2 decision 1). Same-site headers, as for every cookie-less browser POST.
    'POST /api/contact': { csrf: true, body: false, flag: 'contact', handle: ({ event }) => withFieldErrors(() => submit(deps(), event, undefined)) },
    'POST /api/contact/me': {
      auth: 'authenticated',
      body: false,
      flag: 'contact',
      handle: ({ event, principal }) => withFieldErrors(() => submit(deps(), event, principal)),
    },
    'GET /api/admin/inbox': adminRoute(({ event }) => listMessages(deps(), event)),
    'GET /api/admin/inbox/count': adminRoute(async () => json(200, { new: await countNew(deps()) })),
    'GET /api/admin/inbox/{id}': adminRoute(({ event, principal }) => getMessage(deps(), principal, event)),
    'PUT /api/admin/inbox/{id}': adminRoute(({ event, principal, body }) => updateMessage(deps(), principal, event, body)),
    'POST /api/admin/inbox/{id}/replies': adminRoute(({ event, principal }) => reply(deps(), principal, event), { body: false }),
    'PUT /api/admin/inbox/{id}/issue': adminRoute(({ event, principal, body }) => setIssue(deps(), principal, event, body)),
  };
}

/** The handler; `flags` replaces the AuthzTable reader for the public route's flag check (tests). */
export function createHandler(deps: () => InboxDeps, flags?: ApiOptions['flags']) {
  return api(inboxRoutes(deps), { flags });
}

// ------------------------------------------------------------ wiring

let production: InboxDeps | undefined;

function productionDeps(): InboxDeps {
  production ??= {
    db: ddb,
    tables: { inbox: config.inboxTable, authz: config.authzTable },
    mail: {
      client: new SESv2Client({}) as unknown as Sender,
      from: config.emailFrom,
      configurationSet: config.emailConfigurationSet,
      siteOrigin: config.siteOrigin,
      notifyAddress: config.inboxNotifyAddress,
      replyTo: config.inboxReplyTo,
    },
    repository: config.inboxIssueRepository,
    clock: Date.now,
  };
  return production;
}

export const routes = inboxRoutes(productionDeps);
export const handler = api(routes);
