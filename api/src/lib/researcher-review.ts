// Researcher applications, review routes (docs/design/researcher-applications.md
// §3, §5): the queue, one application in full, approve or reject, the preview of
// a decision's email, and changing a rejection's resubmission terms. Served by
// ResearcherFunction next to the applicant routes. Every route requires
// `researchers:review` in code (the route's `auth`), on top of the authorizer's
// route map.
//
// Rules:
// - Decisions are conditional on the application's status and version, so two
//   reviewers can't both decide it and a decision can't land on a version the
//   reviewer didn't see.
// - Nobody decides, or changes the terms of, their own application, even an admin.
// - Approval: Cognito AdminAddUserToGroup('researcher'), then tokensValidAfter
//   (authorization.md §4.1), then the decision with its audit entry through
//   writeWithAudit. If Cognito fails, nothing is recorded. If the writes after
//   it fail (after retries) or lose a race, the role is removed again unless the
//   applicant held it before or the application is approved anyway
//   (authorization.md §12).
// - Every decision and resubmission change is audited (action researcher.*,
//   target APPLICATION#<id>, targetSub the applicant, so account erasure finds it).
import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import {
  AdminAddUserToGroupCommand,
  AdminGetUserCommand,
  AdminListGroupsForUserCommand,
  AdminRemoveUserFromGroupCommand,
} from '@aws-sdk/client-cognito-identity-provider';
import { GetCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import {
  type ApplicationItem,
  type Item,
  isCancelled,
  loadUser,
  OPEN_SK,
  RESEARCHER,
  RESEARCHERS_REVIEW,
  type UserRecords,
} from './applications.ts';
import { auditOrUndo, retried, type Sleep } from './audit-guard.ts';
import type { AuthzStore, DocClient, TransactItem } from './authz.ts';
import { HttpError, json, type Result } from './http.ts';
import type { Principal, Routes } from './middleware.ts';
import { FORM_FIELDS } from '../../../shared/researcher-application.ts';
import type { ApplicationStatus, Resubmission } from './researcher-application.ts';
import { approvedEmail, type Email, type Mailer, rejectedEmail, sendEmail } from './researcher-email.ts';
import { count } from './usage.ts';

/** Anything with the SDK's `send`; stubbed in tests. */
export interface Sender {
  send(command: unknown): Promise<unknown>;
}

export interface ReviewDeps {
  db: DocClient;
  tables: { applications: string; profile: string };
  /** Milliseconds; Date.now in production. */
  clock: () => number;
  cognito: Sender;
  userPoolId: string;
  /** AuthzTable: the applicant's USER#<sub> META item (tokensValidAfter). */
  authzTable: string;
  store: Pick<AuthzStore, 'writeWithAudit'>;
  /** Decision emails (SES). */
  mailer: Mailer;
  /** Waits between retries of the approval's writes; setTimeout in production. */
  wait: Sleep;
}

// ------------------------------------------------------------ limits

export const MAX_MESSAGE = 2000;
export const MAX_NOTE = 2000;
export const DEFAULT_DAYS = 30;
export const MIN_DAYS = 1;
export const MAX_DAYS = 365;
const PAGE_DEFAULT = 25;
const PAGE_MAX = 100;
const DAY_MS = 86_400_000;

/** The queue's order when no status is asked for: pending first. */
export const QUEUE_ORDER: readonly ApplicationStatus[] = ['pending', 'rejected', 'approved', 'withdrawn'];
// Application ids are UUIDs.
const ID = /^[0-9A-Za-z-]{1,64}$/;
// No control characters other than tab and newline (carriage returns are normalized away).
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f]/;

// ------------------------------------------------------------ helpers

function bad(code: string, message: string): never {
  throw new HttpError(400, code, message);
}

const errName = (err: unknown) => (err instanceof Error ? err.name : 'Error');

function idParam(event: APIGatewayProxyEventV2): string {
  const id = event.pathParameters?.id;
  if (!id || !ID.test(id)) bad('invalid_id', 'That is not an application id.');
  return id;
}

/** Optional free text: absent when empty; trimmed; at most `max` characters. */
function optionalText(body: Record<string, unknown>, key: string, max: number): string | undefined {
  const raw = body[key];
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'string') bad(`invalid_${key}`, `${key} must be text.`);
  const value = raw.replace(/\r\n?/g, '\n').trim();
  if (!value) return undefined;
  if (value.length > max) bad(`invalid_${key}`, `${key} must be at most ${max} characters.`);
  if (CONTROL.test(value)) bad(`invalid_${key}`, `${key} contains characters that are not allowed.`);
  return value;
}

export interface ResubmissionChoice {
  stored: Resubmission;
  /** The N of "after N days", as the reviewer chose it. */
  days?: number;
}

/** `resubmission` ('edit' | 'after_days' | 'banned') and, for after_days, `days` (1–365, default 30). */
export function readResubmission(body: Record<string, unknown>, now: number): ResubmissionChoice {
  const option = body.resubmission;
  if (option !== 'after_days' && body.days !== undefined && body.days !== null) {
    bad('invalid_days', 'days goes only with resubmission "after_days".');
  }
  switch (option) {
    case 'edit':
      return { stored: { option: 'edit' } };
    case 'banned':
      return { stored: { option: 'banned' } };
    case 'after_days': {
      const days = body.days === undefined || body.days === null ? DEFAULT_DAYS : body.days;
      if (typeof days !== 'number' || !Number.isInteger(days) || days < MIN_DAYS || days > MAX_DAYS) {
        bad('invalid_days', `days must be a whole number from ${MIN_DAYS} to ${MAX_DAYS}.`);
      }
      return { stored: { option: 'after', after: new Date(now + days * DAY_MS).toISOString() }, days };
    }
    default:
      bad('invalid_resubmission', 'resubmission must be "edit", "after_days" or "banned".');
  }
}

function readVersion(body: Record<string, unknown>): number {
  const v = body.version;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 1) {
    bad('invalid_version', 'version must be the version of the application you reviewed.');
  }
  return v;
}

// ------------------------------------------------------------ cursors (queue)

interface Cursor {
  /** The status filter the cursor belongs to ('' for all). */
  f: string;
  /** Index into the statuses listed. */
  s: number;
  /** LastEvaluatedKey within that status, if partway. */
  k?: Record<string, string>;
}

const KEY_FIELDS = ['pk', 'sk', 'statusKey', 'submittedAt'];

function encodeCursor(c: Cursor): string {
  return Buffer.from(JSON.stringify(c)).toString('base64url');
}

function decodeCursor(raw: string, filter: string, statuses: readonly string[]): Cursor {
  const invalid = () => bad('invalid_cursor', 'That cursor is not valid; start from the first page.');
  let c: unknown;
  try {
    c = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
  } catch {
    invalid();
  }
  if (!c || typeof c !== 'object') invalid();
  const { f, s, k } = c as Record<string, unknown>;
  if (f !== filter || typeof s !== 'number' || !Number.isInteger(s) || s < 0 || s >= statuses.length) invalid();
  if (k === undefined) return { f: filter, s: s as number };
  if (!k || typeof k !== 'object' || Array.isArray(k)) invalid();
  const key = k as Record<string, unknown>;
  const names = Object.keys(key).sort();
  if (names.join() !== [...KEY_FIELDS].sort().join() || names.some((n) => typeof key[n] !== 'string')) invalid();
  if (key.statusKey !== statuses[s as number] || !String(key.pk).startsWith('USER#')) invalid();
  return { f: filter, s: s as number, k: key as Record<string, string> };
}

// ------------------------------------------------------------ the queue

async function pendingCount(deps: ReviewDeps): Promise<number> {
  let total = 0;
  let start: Record<string, unknown> | undefined;
  do {
    const page = await deps.db.send(
      new QueryCommand({
        TableName: deps.tables.applications,
        IndexName: 'queue',
        KeyConditionExpression: 'statusKey = :s',
        ExpressionAttributeValues: { ':s': 'pending' },
        Select: 'COUNT',
        ExclusiveStartKey: start,
      }),
    );
    total += page.Count ?? 0;
    start = page.LastEvaluatedKey;
  } while (start);
  return total;
}

async function listQueue(deps: ReviewDeps, principal: Principal, event: APIGatewayProxyEventV2): Promise<Result> {
  const q = event.queryStringParameters ?? {};
  const filter = q.status ?? '';
  if (filter && !QUEUE_ORDER.includes(filter as ApplicationStatus)) {
    bad('invalid_status', `status must be one of ${QUEUE_ORDER.join(', ')}.`);
  }
  const statuses = filter ? [filter] : QUEUE_ORDER;
  let limit = PAGE_DEFAULT;
  if (q.limit !== undefined) {
    limit = Number(q.limit);
    if (!/^\d+$/.test(q.limit) || limit < 1 || limit > PAGE_MAX) bad('invalid_limit', `limit must be 1 to ${PAGE_MAX}.`);
  }
  const cursor: Cursor = q.cursor ? decodeCursor(q.cursor, filter, statuses) : { f: filter, s: 0 };

  const items: Item[] = [];
  let s = cursor.s;
  let key: Record<string, unknown> | undefined = cursor.k;
  while (s < statuses.length && items.length < limit) {
    const page = await deps.db.send(
      new QueryCommand({
        TableName: deps.tables.applications,
        IndexName: 'queue',
        KeyConditionExpression: 'statusKey = :s',
        ExpressionAttributeValues: { ':s': statuses[s] },
        // Oldest submission first.
        ScanIndexForward: true,
        Limit: limit - items.length,
        ExclusiveStartKey: key,
      }),
    );
    items.push(...(page.Items ?? []));
    if (page.LastEvaluatedKey) key = page.LastEvaluatedKey;
    else {
      s++;
      key = undefined;
    }
  }
  const next =
    s < statuses.length
      ? encodeCursor({ f: filter, s, ...(key ? { k: Object.fromEntries(KEY_FIELDS.map((n) => [n, String(key![n])])) } : {}) })
      : null;

  const mine = `USER#${principal.sub}`;
  return json(200, {
    applications: items.map((i) => {
      const form = (i.form ?? {}) as Item;
      return {
        id: i.id,
        status: i.statusKey,
        name: i.name ?? null,
        institution: form.institution ?? null,
        institutionKind: form.institutionKind ?? null,
        position: form.position ?? null,
        submittedAt: i.submittedAt,
        version: i.version,
        mine: i.pk === mine,
      };
    }),
    cursor: next,
    pendingCount: await pendingCount(deps),
  });
}

// ------------------------------------------------------------ one application

interface Found {
  app: ApplicationItem;
  records: UserRecords;
}

/** The application with this id and everything else in its applicant's partition, or 404. */
async function find(deps: ReviewDeps, id: string): Promise<Found> {
  const out = await deps.db.send(
    new QueryCommand({
      TableName: deps.tables.applications,
      IndexName: 'by-id',
      KeyConditionExpression: 'id = :id',
      ExpressionAttributeValues: { ':id': id },
    }),
  );
  const keys = (out.Items ?? []).find((i) => typeof i.pk === 'string' && String(i.pk).startsWith('USER#'));
  if (!keys) throw new HttpError(404, 'not_found', 'There is no such application.');
  const sub = String(keys.pk).slice('USER#'.length);
  // The index is eventually consistent; the partition read is not.
  const records = await loadUser(deps.db, deps.tables.applications, sub);
  const app = records.apps.find((a) => a.sk === keys.sk && a.id === id);
  if (!app) throw new HttpError(404, 'not_found', 'There is no such application.');
  return { app, records };
}

const bySk = (a: Item, b: Item) => String(a.sk).localeCompare(String(b.sk));

function decisionsOf(app: ApplicationItem, records: UserRecords, principal: Principal) {
  return [...(records.decisions.get(app.sk) ?? [])].sort(bySk).map((d) => ({
    at: d.at,
    decision: d.decision,
    version: d.version ?? null,
    reviewerSub: d.reviewerSub ?? null,
    mine: d.reviewerSub === principal.sub,
    resubmission: d.resubmission ?? null,
    days: d.days ?? null,
    message: typeof d.message === 'string' ? d.message : null,
    note: typeof d.note === 'string' ? d.note : null,
  }));
}

/** Form fields whose answers differ between two versions. */
export function changedFields(before: Item, after: Item): string[] {
  return FORM_FIELDS.filter((f) => JSON.stringify(before[f] ?? null) !== JSON.stringify(after[f] ?? null));
}

function versionsOf(app: ApplicationItem, records: UserRecords) {
  const earlier = [...(records.versions.get(app.sk) ?? [])]
    .sort((a, b) => Number(a.version) - Number(b.version))
    .map((v) => ({
      version: Number(v.version),
      submittedAt: v.submittedAt,
      noticeVersion: v.noticeVersion,
      noticeAcceptedAt: v.noticeAcceptedAt,
      form: v.form as Item,
      current: false,
    }));
  return [
    ...earlier,
    {
      version: app.version,
      submittedAt: app.submittedAt,
      noticeVersion: app.noticeVersion,
      noticeAcceptedAt: app.noticeAcceptedAt,
      form: app.form as unknown as Item,
      current: true,
    },
  ];
}

/** What changed in the current version since the version last rejected; null if never rejected. */
function sinceLastRejection(app: ApplicationItem, records: UserRecords, versions: ReturnType<typeof versionsOf>) {
  const rejection = [...(records.decisions.get(app.sk) ?? [])].sort(bySk).reverse().find((d) => d.decision === 'reject');
  if (!rejection) return null;
  const rejected = versions.find((v) => v.version === Number(rejection.version));
  if (!rejected) return null;
  return { rejectedVersion: rejected.version, fields: changedFields(rejected.form, app.form as unknown as Item) };
}

function applicationSummary(app: ApplicationItem, records: UserRecords, principal: Principal) {
  return {
    id: app.id,
    status: app.status,
    version: app.version,
    createdAt: app.createdAt,
    submittedAt: app.submittedAt,
    decidedAt: app.decidedAt ?? null,
    withdrawnAt: app.withdrawnAt ?? null,
    resubmission: app.status === 'rejected' ? (app.resubmission ?? null) : null,
    noticeVersion: app.noticeVersion,
    noticeAcceptedAt: app.noticeAcceptedAt,
    form: app.form,
    decisions: decisionsOf(app, records, principal),
  };
}

interface CognitoUser {
  UserCreateDate?: Date | string;
  UserAttributes?: { Name?: string; Value?: string }[];
  UserMFASettingList?: string[];
}

/** Account age, email verified, MFA, sign-in method and researcher role, from Cognito; null if the user is gone. */
/** The user's Cognito groups (every page). */
async function groupsOf(deps: ReviewDeps, username: string): Promise<string[]> {
  const groups: string[] = [];
  let token: string | undefined;
  do {
    const out = (await deps.cognito.send(
      new AdminListGroupsForUserCommand({ UserPoolId: deps.userPoolId, Username: username, Limit: 60, NextToken: token }),
    )) as { Groups?: { GroupName?: string }[]; NextToken?: string };
    for (const g of out.Groups ?? []) if (g.GroupName) groups.push(g.GroupName);
    token = out.NextToken;
  } while (token);
  return groups;
}

async function accountFacts(deps: ReviewDeps, app: ApplicationItem) {
  const username = app.username ?? app.sub;
  let user: CognitoUser;
  let groups: string[];
  try {
    user = (await deps.cognito.send(new AdminGetUserCommand({ UserPoolId: deps.userPoolId, Username: username }))) as CognitoUser;
    groups = await groupsOf(deps, username);
  } catch (err) {
    if (errName(err) === 'UserNotFoundException') return null;
    throw err;
  }
  const attr = (n: string) => user.UserAttributes?.find((a) => a.Name === n)?.Value;
  const created = user.UserCreateDate ? new Date(user.UserCreateDate) : undefined;
  const createdAt = created && !Number.isNaN(created.getTime()) ? created.toISOString() : null;
  // Federated users carry an `identities` attribute naming their provider; the rest sign in with a password.
  let signInMethod = 'password';
  try {
    const identities = JSON.parse(attr('identities') ?? '[]') as { providerName?: unknown }[];
    const providers = identities.map((i) => i.providerName).filter((p): p is string => typeof p === 'string');
    if (providers.length > 0) signInMethod = providers.join(', ');
  } catch {
    signInMethod = 'federated';
  }
  return {
    createdAt,
    ageDays: createdAt ? Math.floor((deps.clock() - Date.parse(createdAt)) / DAY_MS) : null,
    emailVerified: attr('email_verified') === 'true',
    mfaEnabled: (user.UserMFASettingList ?? []).length > 0,
    signInMethod,
    isResearcher: groups.includes(RESEARCHER),
    // Roles that exclude the researcher permission: approving would grant nothing usable (409 `excluded`).
    researcherExcludedBy: await researcherExcludedBy(deps, groups),
  };
}

/** The permission approval gives (through the `researcher` role), which a role may exclude (docs/design/equipment.md §2). */
const RESEARCHER_PERMISSION = 'researcher';

/**
 * The roles among `groups` that exclude the researcher permission
 * (ROLE#<group>/EXCL#researcher), read by key, strongly consistently.
 */
async function researcherExcludedBy(deps: ReviewDeps, groups: readonly string[]): Promise<string[]> {
  const found = await Promise.all(
    groups.map(async (g) => {
      const { Item } = (await deps.db.send(
        new GetCommand({ TableName: deps.authzTable, Key: { pk: `ROLE#${g}`, sk: `EXCL#${RESEARCHER_PERMISSION}` }, ConsistentRead: true }),
      )) as { Item?: Item };
      return Item ? g : undefined;
    }),
  );
  return found.filter((g): g is string => g !== undefined).sort();
}

/** 409 `excluded` if the applicant is in a role that excludes the researcher permission; undefined otherwise. */
async function refuseExcluded(deps: ReviewDeps, app: ApplicationItem): Promise<Result | undefined> {
  let groups: string[];
  try {
    groups = await groupsOf(deps, usernameOf(app));
  } catch (err) {
    // The error's name only: Cognito messages may quote the username.
    console.error('researcher: approval stopped; reading the applicant\'s roles failed', { id: app.id, error: errName(err) });
    throw new HttpError(502, 'role_change_failed', 'The applicant\'s roles could not be read. Nothing was recorded; try again.');
  }
  const excludedBy = await researcherExcludedBy(deps, groups);
  if (excludedBy.length === 0) return undefined;
  const roles = excludedBy.map((r) => `"${r}"`).join(', ');
  return json(409, {
    error: 'excluded',
    message: `The applicant is in ${excludedBy.length === 1 ? 'the role' : 'the roles'} ${roles}, which ${excludedBy.length === 1 ? 'excludes' : 'exclude'} the researcher permission, so approving would grant nothing usable. Nothing changed. Remove them from ${excludedBy.length === 1 ? 'that role' : 'those roles'} first, or reject the application.`,
    excludedBy,
  });
}

async function profileOf(deps: ReviewDeps, sub: string) {
  const { Item } = (await deps.db.send(new GetCommand({ TableName: deps.tables.profile, Key: { sub } }))) as { Item?: Item };
  if (!Item) return null;
  const name = [Item.givenName, Item.familyName].filter((n) => typeof n === 'string' && n.trim()).join(' ');
  return { name, email: typeof Item.email === 'string' ? Item.email : null };
}

async function detailView(deps: ReviewDeps, principal: Principal, { app, records }: Found) {
  const [account, profile] = await Promise.all([accountFacts(deps, app), profileOf(deps, app.sub)]);
  const versions = versionsOf(app, records);
  return {
    application: {
      ...applicationSummary(app, records, principal),
      name: app.name,
      mine: app.sub === principal.sub,
    },
    applicant: { sub: app.sub, name: profile?.name ?? app.name, email: profile?.email ?? null },
    versions,
    changedSinceLastRejection: sinceLastRejection(app, records, versions),
    otherApplications: records.apps
      .filter((a) => a !== app)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((a) => applicationSummary(a, records, principal)),
    account,
  };
}

async function getDetail(deps: ReviewDeps, principal: Principal, event: APIGatewayProxyEventV2): Promise<Result> {
  return json(200, await detailView(deps, principal, await find(deps, idParam(event))));
}

// ------------------------------------------------------------ decisions

function refuseOwn(app: ApplicationItem, principal: Principal): void {
  if (app.sub === principal.sub) throw new HttpError(403, 'own_application', 'You cannot review your own application.');
}

const CONFLICT = 'The application changed while saving (another reviewer, or the applicant). Reload it and try again.';

/** The app Put, conditional on the status and version that were reviewed. */
function appPut(deps: ReviewDeps, updated: ApplicationItem, status: ApplicationStatus, version: number): TransactItem {
  return {
    Put: {
      TableName: deps.tables.applications,
      Item: updated as unknown as Item,
      ConditionExpression: '#status = :status AND #version = :version',
      ExpressionAttributeNames: { '#status': 'status', '#version': 'version' },
      ExpressionAttributeValues: { ':status': status, ':version': version },
    },
  };
}

function decisionPut(deps: ReviewDeps, app: ApplicationItem, at: string, fields: Item): TransactItem {
  return {
    Put: {
      TableName: deps.tables.applications,
      Item: { pk: app.pk, sk: `${app.sk}#D#${at}`, at, version: app.version, ...fields },
      ConditionExpression: 'attribute_not_exists(pk)',
    },
  };
}

function openDelete(deps: ReviewDeps, app: ApplicationItem): TransactItem {
  return {
    Delete: {
      TableName: deps.tables.applications,
      Key: { pk: app.pk, sk: OPEN_SK },
      ConditionExpression: '#applicationSk = :sk',
      ExpressionAttributeNames: { '#applicationSk': 'applicationSk' },
      ExpressionAttributeValues: { ':sk': app.sk },
    },
  };
}

interface DecisionDraft {
  decision: 'approve' | 'reject';
  /** Present on a rejection. */
  choice?: ResubmissionChoice;
  /** The message to the applicant, on a rejection; absent when empty. */
  message?: string;
}

/** `decision`, and for a rejection its terms and message: what a decision and its email preview both read. */
function readDecision(body: Record<string, unknown>, now: number): DecisionDraft {
  const decision = body.decision;
  if (decision !== 'approve' && decision !== 'reject') bad('invalid_decision', 'decision must be "approve" or "reject".');
  if (decision === 'reject') {
    return { decision, choice: readResubmission(body, now), message: optionalText(body, 'message', MAX_MESSAGE) };
  }
  for (const key of ['resubmission', 'days', 'message'] as const) {
    if (body[key] !== undefined && body[key] !== null) bad(`invalid_${key}`, `An approval takes no ${key}.`);
  }
  return { decision };
}

async function decide(deps: ReviewDeps, principal: Principal, event: APIGatewayProxyEventV2, body: Record<string, unknown>): Promise<Result> {
  const id = idParam(event);
  const now = deps.clock();
  const { decision, choice, message } = readDecision(body, now);
  const version = readVersion(body);
  const note = optionalText(body, 'note', MAX_NOTE);

  const found = await find(deps, id);
  const { app } = found;
  refuseOwn(app, principal);
  if (app.status !== 'pending') throw new HttpError(409, 'not_pending', `This application is ${app.status}, not waiting for a decision.`);
  if (app.version !== version) {
    throw new HttpError(409, 'stale_version', 'The applicant has submitted a new version since you opened it. Reload it and review again.');
  }

  if (decision === 'approve') {
    const refused = await refuseExcluded(deps, app);
    if (refused) return refused;
  }
  const added = decision === 'approve' ? await addToResearcherRole(deps, app) : false;

  const at = new Date(now).toISOString();
  const updated: ApplicationItem = {
    ...app,
    status: decision === 'approve' ? 'approved' : 'rejected',
    statusKey: decision === 'approve' ? 'approved' : 'rejected',
    decidedAt: at,
    updatedAt: at,
  };
  if (choice) updated.resubmission = choice.stored;
  else delete updated.resubmission;

  const record: Item = { decision, reviewerSub: principal.sub };
  if (choice) record.resubmission = choice.stored;
  if (choice?.days !== undefined) record.days = choice.days;
  if (message) record.message = message;
  if (note) record.note = note;

  const write = () =>
    deps.store.writeWithAudit([appPut(deps, updated, 'pending', version), decisionPut(deps, app, at, record), openDelete(deps, app)], {
      actorSub: principal.sub,
      action: decision === 'approve' ? 'researcher.approve' : 'researcher.reject',
      target: `APPLICATION#${app.id}`,
      targetSub: app.sub,
      // Never the message or note themselves: the audit log shows changes, not correspondence.
      before: { status: 'pending', version },
      after: {
        status: updated.status,
        version,
        ...(choice ? { resubmission: choice.stored } : {}),
        message: message !== undefined,
        note: note !== undefined,
      },
    });
  try {
    if (decision === 'approve') {
      await auditOrUndo({
        // tokensValidAfter, then the decision: both after the role change, both retried.
        write: async () => {
          await retried(() => setTokensValidAfter(deps, app.sub), deps.wait);
          await retried(write, deps.wait, (err) => !isCancelled(err));
        },
        undo: async () => {
          if (added && !(await undoApproval(deps, app))) throw new Error('role not removed');
        },
        wait: deps.wait,
        // Retried inside `write`; a lost race is handled below.
        retryable: () => false,
        passThrough: isCancelled,
        context: { action: 'researcher.approve', id: app.id, sub: app.sub },
        manualFix: `The applicant (${app.sub}) was added to the researcher role and the application is not approved: remove the role in the Users tab.`,
      });
    } else {
      await write();
    }
  } catch (err) {
    if (!isCancelled(err)) throw err;
    if (decision === 'approve' && added) await reportApprovalConflict(deps, app);
    throw new HttpError(409, 'conflict', CONFLICT);
  }
  count('event', decision === 'approve' ? 'researcher.approved' : 'researcher.rejected');
  const emailSent = await notifyApplicant(deps, updated, message);
  return json(200, { ...(await detailView(deps, principal, await find(deps, id))), emailSent });
}

/**
 * Emails the applicant after the decision is recorded. A failure is logged
 * (error name only: no address, name or message) and never undoes the
 * decision; the reviewer is told through `emailSent: false`.
 */
async function notifyApplicant(deps: ReviewDeps, app: ApplicationItem, message: string | undefined): Promise<boolean> {
  try {
    const profile = await profileOf(deps, app.sub);
    if (!profile?.email) throw new Error('NoEmailAddress');
    const email = decisionEmail(deps, profile.name, app.status === 'approved' ? undefined : (app.resubmission as Resubmission), message);
    await sendEmail(deps.mailer, profile.email, email);
    return true;
  } catch (err) {
    console.error('researcher: decision saved; email not sent', { id: app.id, error: errName(err) });
    return false;
  }
}

/** The decision email: an approval without `resubmission`, a rejection with it. */
function decisionEmail(deps: ReviewDeps, name: string | undefined, resubmission: Resubmission | undefined, message: string | undefined): Email {
  const siteOrigin = deps.mailer.siteOrigin;
  return resubmission
    ? rejectedEmail({ name: name || undefined, siteOrigin, resubmission, message })
    : approvedEmail({ name: name || undefined, siteOrigin });
}

/**
 * The email a drafted decision would send (`{ subject, text }`), rendered by
 * researcher-email.ts, so the Researchers tab keeps no copy of the wording.
 * No side effects: nothing is written, sent, counted or audited. The body is
 * read as a decision's (`decision`, and for a rejection `resubmission`, `days`,
 * `message`); `version` and `note` are not needed and are ignored.
 */
async function emailPreview(deps: ReviewDeps, event: APIGatewayProxyEventV2, body: Record<string, unknown>): Promise<Result> {
  const id = idParam(event);
  const draft = readDecision(body, deps.clock());
  const { app } = await find(deps, id);
  const profile = await profileOf(deps, app.sub);
  const email = decisionEmail(deps, profile?.name ?? app.name, draft.choice?.stored, draft.message);
  return json(200, { subject: email.subject, text: email.text });
}

const usernameOf = (app: ApplicationItem) => app.username ?? app.sub;

/**
 * Approval's first step: the Cognito group. Returns whether this approval added
 * it (false if the applicant already held the role, so undoing it must not
 * remove it). If Cognito fails, the error stops the approval before anything is
 * recorded.
 */
async function addToResearcherRole(deps: ReviewDeps, app: ApplicationItem): Promise<boolean> {
  try {
    if ((await groupsOf(deps, usernameOf(app))).includes(RESEARCHER)) return false;
    await deps.cognito.send(new AdminAddUserToGroupCommand({ UserPoolId: deps.userPoolId, Username: usernameOf(app), GroupName: RESEARCHER }));
    return true;
  } catch (err) {
    // The error's name only: Cognito messages may quote the username.
    console.error('researcher: approval stopped; adding to the researcher role failed', { id: app.id, error: errName(err) });
    throw new HttpError(502, 'role_change_failed', 'The applicant could not be added to the researcher role. Nothing was recorded; try again.');
  }
}

/** tokensValidAfter, so the new role reaches the applicant on their next request (authorization.md §4.1). */
async function setTokensValidAfter(deps: ReviewDeps, sub: string): Promise<void> {
  await deps.db.send(
    new UpdateCommand({
      TableName: deps.authzTable,
      Key: { pk: `USER#${sub}`, sk: 'META' },
      // Epoch seconds, like the token's iat (as the admin API sets it).
      UpdateExpression: 'SET tokensValidAfter = :t',
      ExpressionAttributeValues: { ':t': Math.floor(deps.clock() / 1000) },
    }),
  );
}

/**
 * Undoes this approval's role change: removes the researcher role unless the
 * application is approved anyway (another reviewer's approval holds it; if the
 * application can't be read, the role is removed: fail closed). True when
 * nothing is left to fix by hand.
 */
async function undoApproval(deps: ReviewDeps, app: ApplicationItem): Promise<boolean> {
  let now: ApplicationItem | undefined;
  try {
    now = (await loadUser(deps.db, deps.tables.applications, app.sub)).apps.find((a) => a.sk === app.sk);
  } catch {
    now = undefined;
  }
  if (now?.status === 'approved') return true;
  try {
    await deps.cognito.send(new AdminRemoveUserFromGroupCommand({ UserPoolId: deps.userPoolId, Username: usernameOf(app), GroupName: RESEARCHER }));
    return true;
  } catch (err) {
    console.error('researcher: removing the researcher role again failed', { id: app.id, sub: app.sub, error: errName(err) });
    return false;
  }
}

/**
 * The approval lost a race after Cognito had added the role. The role is
 * removed again (undoApproval); if that fails, the applicant holds the role
 * without an approval: say so, so a reviewer removes it (Users tab).
 */
async function reportApprovalConflict(deps: ReviewDeps, app: ApplicationItem): Promise<void> {
  if (await undoApproval(deps, app)) return;
  console.error('researcher: approval not recorded after the researcher role was added', { id: app.id, sub: app.sub });
  throw new HttpError(
    409,
    'conflict_role_added',
    `${CONFLICT} The applicant was already added to the researcher role and the application is not approved: remove the role in the Users tab unless you approve it.`,
  );
}

async function changeResubmission(
  deps: ReviewDeps,
  principal: Principal,
  event: APIGatewayProxyEventV2,
  body: Record<string, unknown>,
): Promise<Result> {
  const id = idParam(event);
  const now = deps.clock();
  const choice = readResubmission(body, now);
  if (body.message !== undefined && body.message !== null) {
    bad('invalid_message', 'A change of resubmission terms carries no message to the applicant.');
  }
  const note = optionalText(body, 'note', MAX_NOTE);

  const found = await find(deps, id);
  const { app } = found;
  refuseOwn(app, principal);
  if (app.status !== 'rejected') {
    throw new HttpError(409, 'not_rejected', `Only a rejected application has resubmission terms; this one is ${app.status}.`);
  }

  const at = new Date(now).toISOString();
  const updated: ApplicationItem = { ...app, resubmission: choice.stored, updatedAt: at };
  const record: Item = { decision: 'resubmission', reviewerSub: principal.sub, resubmission: choice.stored };
  if (choice.days !== undefined) record.days = choice.days;
  if (note) record.note = note;
  try {
    await deps.store.writeWithAudit([appPut(deps, updated, 'rejected', app.version), decisionPut(deps, app, at, record)], {
      actorSub: principal.sub,
      action: 'researcher.resubmission.set',
      target: `APPLICATION#${app.id}`,
      targetSub: app.sub,
      before: { resubmission: app.resubmission ?? null },
      after: { resubmission: choice.stored, note: note !== undefined },
    });
  } catch (err) {
    if (isCancelled(err)) throw new HttpError(409, 'conflict', CONFLICT);
    throw err;
  }
  return json(200, await detailView(deps, principal, await find(deps, id)));
}

// ------------------------------------------------------------ routes

export function reviewRoutes(deps: () => ReviewDeps): Routes {
  return {
    'GET /api/researcher-applications': {
      auth: RESEARCHERS_REVIEW,
      flag: 'researchers',
      handle: ({ principal, event }) => listQueue(deps(), principal, event),
    },
    'GET /api/researcher-applications/{id}': {
      auth: RESEARCHERS_REVIEW,
      flag: 'researchers',
      handle: ({ principal, event }) => getDetail(deps(), principal, event),
    },
    'POST /api/researcher-applications/{id}/decision': {
      auth: RESEARCHERS_REVIEW,
      flag: 'researchers',
      handle: ({ principal, event, body }) => decide(deps(), principal, event, body),
    },
    'POST /api/researcher-applications/{id}/email-preview': {
      auth: RESEARCHERS_REVIEW,
      flag: 'researchers',
      handle: ({ event, body }) => emailPreview(deps(), event, body),
    },
    'PUT /api/researcher-applications/{id}/resubmission': {
      auth: RESEARCHERS_REVIEW,
      flag: 'researchers',
      handle: ({ principal, event, body }) => changeResubmission(deps(), principal, event, body),
    },
  };
}
