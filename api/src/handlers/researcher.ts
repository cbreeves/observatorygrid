// Researcher applications, applicant routes (docs/design/researcher-applications.md §5).
// Reached only through the JWE authorizer; every route is `authenticated`, and
// works on the caller's own applications only. The review routes (T-018) join
// this function later.
//
// ApplicationsTable items (§6), all under pk USER#<sub>:
//   APP#<createdAt>#<id>          the application: status, current form, version, notice accepted, ...
//   APP#<createdAt>#<id>#V#<n>    an earlier version of the form, kept on resubmission
//   APP#<createdAt>#<id>#D#<at>   a decision or resubmission change (written by the review API)
//   OPEN                          present while an application is pending: makes "at most one
//                                 pending application" an atomic condition
import { randomUUID } from 'node:crypto';
import { GetCommand, QueryCommand, TransactWriteCommand, type QueryCommandInput } from '@aws-sdk/lib-dynamodb';
import type { DocClient } from '../lib/authz.ts';
import { config } from '../lib/config.ts';
import { HttpError, json, type Result } from '../lib/http.ts';
import { api, type Principal, type Routes } from '../lib/middleware.ts';
import {
  type ApplicationForm,
  type ApplicationStatus,
  currentApplication,
  nextSteps,
  type Resubmission,
  validateApplication,
} from '../lib/researcher-application.ts';
import { ddb } from '../lib/sessions.ts';
import { count } from '../lib/usage.ts';

/** The permission (and Cognito group) approval grants (§4). */
export const RESEARCHER = 'researcher';
export const OPEN_SK = 'OPEN';

export interface ResearcherDeps {
  db: DocClient;
  tables: { applications: string; profile: string };
  /** The Researcher Privacy Notice version submissions must have accepted (RESEARCHER_NOTICE_VERSION). */
  noticeVersion: string;
  /** Milliseconds; Date.now in production. */
  clock: () => number;
  newId: () => string;
}

type Item = Record<string, unknown>;

/** The stored application (the APP#<createdAt>#<id> item). */
export interface ApplicationItem {
  pk: string;
  sk: string;
  id: string;
  sub: string;
  status: ApplicationStatus;
  /** Queue index hash key; mirrors status. */
  statusKey: ApplicationStatus;
  createdAt: string;
  /** When the current version was submitted; queue index range key. */
  submittedAt: string;
  updatedAt: string;
  version: number;
  form: ApplicationForm;
  noticeVersion: string;
  noticeAcceptedAt: string;
  /** Applicant's name from the profile at submission, for the reviewers' queue. */
  name: string;
  resubmission?: Resubmission;
  decidedAt?: string;
  withdrawnAt?: string;
}

const APP_SK = /^APP#[^#]+#[^#]+$/;
const VERSION_SK = /^(APP#[^#]+#[^#]+)#V#(\d+)$/;
const DECISION_SK = /^(APP#[^#]+#[^#]+)#D#(.+)$/;

// ------------------------------------------------------------ reads

async function queryAll(db: DocClient, input: Omit<QueryCommandInput, 'ExclusiveStartKey'>): Promise<Item[]> {
  const items: Item[] = [];
  let start: Record<string, unknown> | undefined;
  do {
    const page = await db.send(new QueryCommand({ ...input, ExclusiveStartKey: start }));
    items.push(...(page.Items ?? []));
    start = page.LastEvaluatedKey;
  } while (start);
  return items;
}

interface UserRecords {
  apps: ApplicationItem[];
  versions: Map<string, Item[]>;
  decisions: Map<string, Item[]>;
  open: Item | undefined;
}

async function loadUser(deps: ResearcherDeps, sub: string): Promise<UserRecords> {
  const items = await queryAll(deps.db, {
    TableName: deps.tables.applications,
    KeyConditionExpression: 'pk = :pk',
    ExpressionAttributeValues: { ':pk': `USER#${sub}` },
    ConsistentRead: true,
  });
  const records: UserRecords = { apps: [], versions: new Map(), decisions: new Map(), open: undefined };
  const push = (map: Map<string, Item[]>, key: string, item: Item) => map.set(key, [...(map.get(key) ?? []), item]);
  for (const item of items) {
    const sk = String(item.sk);
    let m: RegExpExecArray | null;
    if (sk === OPEN_SK) records.open = item;
    else if (APP_SK.test(sk)) records.apps.push(item as unknown as ApplicationItem);
    else if ((m = VERSION_SK.exec(sk))) push(records.versions, m[1], item);
    else if ((m = DECISION_SK.exec(sk))) push(records.decisions, m[1], item);
  }
  return records;
}

async function applicantName(deps: ResearcherDeps, sub: string): Promise<{ name: string; email: string }> {
  const { Item } = (await deps.db.send(new GetCommand({ TableName: deps.tables.profile, Key: { sub } }))) as { Item?: Item };
  if (!Item) throw new HttpError(404, 'no_profile', 'No profile found. Sign out and sign in again.');
  const name = [Item.givenName, Item.familyName].filter((n) => typeof n === 'string' && n.trim()).join(' ');
  return { name, email: typeof Item.email === 'string' ? Item.email : '' };
}

// ------------------------------------------------------------ views (never internal notes or reviewer identities)

function decisionView(d: Item) {
  const view: Item = { at: d.at, decision: d.decision };
  if (d.resubmission !== undefined) view.resubmission = d.resubmission;
  if (typeof d.message === 'string' && d.message) view.message = d.message;
  return view;
}

function applicationView(app: ApplicationItem, records: UserRecords) {
  const decisions = [...(records.decisions.get(app.sk) ?? [])].sort((a, b) => String(a.sk).localeCompare(String(b.sk)));
  const versions = [...(records.versions.get(app.sk) ?? [])]
    .sort((a, b) => Number(a.version) - Number(b.version))
    .map((v) => ({ version: v.version, submittedAt: v.submittedAt, noticeVersion: v.noticeVersion, noticeAcceptedAt: v.noticeAcceptedAt }));
  const lastRejection = [...decisions].reverse().find((d) => d.decision === 'reject');
  return {
    id: app.id,
    status: app.status,
    version: app.version,
    createdAt: app.createdAt,
    submittedAt: app.submittedAt,
    decidedAt: app.decidedAt ?? null,
    withdrawnAt: app.withdrawnAt ?? null,
    noticeVersion: app.noticeVersion,
    noticeAcceptedAt: app.noticeAcceptedAt,
    resubmission: app.status === 'rejected' ? (app.resubmission ?? null) : null,
    // The message to the applicant from the rejection of this application, if the reviewer wrote one.
    message: app.status === 'rejected' && typeof lastRejection?.message === 'string' && lastRejection.message ? lastRejection.message : null,
    form: app.form,
    earlierVersions: versions,
    decisions: decisions.map(decisionView),
  };
}

async function getApplication(deps: ResearcherDeps, principal: Principal): Promise<Result> {
  const [records, applicant] = await Promise.all([loadUser(deps, principal.sub), applicantName(deps, principal.sub)]);
  const now = new Date(deps.clock());
  const current = currentApplication(records.apps);
  const history = [...records.apps]
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .filter((a) => a !== current)
    .map((a) => applicationView(a, records));
  return json(200, {
    applicant,
    noticeVersion: deps.noticeVersion,
    current: current ? applicationView(current, records) : null,
    next: nextSteps(records.apps, principal.has(RESEARCHER), now),
    history,
  });
}

// ------------------------------------------------------------ writes

/** Checks the notice version and the form; returns the validated form. */
function readSubmission(deps: ResearcherDeps, body: Record<string, unknown>): ApplicationForm {
  if (typeof body.noticeVersion !== 'string' || !body.noticeVersion) {
    throw new HttpError(400, 'invalid_noticeVersion', 'Accept the Researcher Privacy Notice to submit.');
  }
  if (body.noticeVersion !== deps.noticeVersion) {
    throw new HttpError(409, 'notice_changed', 'The Researcher Privacy Notice has changed. Please review it and accept the new version.');
  }
  if (body.confirmAccurate !== true) {
    throw new HttpError(400, 'invalid_confirmAccurate', 'Confirm that the information is accurate and that you are applying on your own behalf.');
  }
  const result = validateApplication(body);
  if (!result.ok) throw new FormError(result.errors);
  return result.form;
}

class FormError extends HttpError {
  readonly fields: Record<string, string>;
  constructor(fields: Record<string, string>) {
    super(400, 'invalid_application', 'Some answers need attention.');
    this.fields = fields;
  }
}

function refuseUnlessMaySubmit(records: UserRecords, principal: Principal, now: Date): void {
  const next = nextSteps(records.apps, principal.has(RESEARCHER), now);
  if (next.isResearcher) throw new HttpError(409, 'already_researcher', 'You are already an approved researcher.');
  if (next.banned) throw new HttpError(403, 'banned', 'You cannot submit further applications.');
  if (next.canWithdraw || records.open) throw new HttpError(409, 'already_pending', 'You already have an application waiting for review.');
  if (next.canSubmitAfter) {
    throw new HttpError(409, 'waiting_period', `You can submit a new application from ${next.canSubmitAfter.slice(0, 10)}.`);
  }
  if (next.canEdit) throw new HttpError(409, 'edit_instead', 'Edit and resubmit your application instead.');
  if (!next.canSubmitNew) throw new HttpError(409, 'cannot_submit', 'You cannot submit an application now.');
}

const isCancelled = (err: unknown) => err instanceof Error && (err.name === 'TransactionCanceledException' || err.name === 'ConditionalCheckFailedException');

async function submit(deps: ResearcherDeps, principal: Principal, body: Record<string, unknown>): Promise<Result> {
  const now = new Date(deps.clock());
  const records = await loadUser(deps, principal.sub);
  refuseUnlessMaySubmit(records, principal, now);
  const form = readSubmission(deps, body);
  const { name } = await applicantName(deps, principal.sub);

  const at = now.toISOString();
  const id = deps.newId();
  const pk = `USER#${principal.sub}`;
  const app: ApplicationItem = {
    pk,
    sk: `APP#${at}#${id}`,
    id,
    sub: principal.sub,
    status: 'pending',
    statusKey: 'pending',
    createdAt: at,
    submittedAt: at,
    updatedAt: at,
    version: 1,
    form,
    noticeVersion: deps.noticeVersion,
    noticeAcceptedAt: at,
    name,
  };
  try {
    await deps.db.send(
      new TransactWriteCommand({
        TransactItems: [
          // At most one pending application, even for two submissions at once.
          { Put: { TableName: deps.tables.applications, Item: { pk, sk: OPEN_SK, applicationSk: app.sk, at }, ConditionExpression: 'attribute_not_exists(pk)' } },
          { Put: { TableName: deps.tables.applications, Item: app as unknown as Item, ConditionExpression: 'attribute_not_exists(pk)' } },
        ],
      }),
    );
  } catch (err) {
    if (isCancelled(err)) throw new HttpError(409, 'already_pending', 'You already have an application waiting for review.');
    throw err;
  }
  count('event', 'researcher.applied');
  return getApplicationAfterWrite(deps, principal, 201);
}

async function resubmit(deps: ResearcherDeps, principal: Principal, body: Record<string, unknown>): Promise<Result> {
  const now = new Date(deps.clock());
  const records = await loadUser(deps, principal.sub);
  const next = nextSteps(records.apps, principal.has(RESEARCHER), now);
  if (next.isResearcher) throw new HttpError(409, 'already_researcher', 'You are already an approved researcher.');
  if (!next.canEdit) throw new HttpError(409, 'cannot_edit', 'This application cannot be edited.');
  const current = currentApplication(records.apps)!;
  const form = readSubmission(deps, body);
  const { name } = await applicantName(deps, principal.sub);

  const at = now.toISOString();
  const previous = {
    pk: current.pk,
    sk: `${current.sk}#V#${current.version}`,
    version: current.version,
    form: current.form,
    noticeVersion: current.noticeVersion,
    noticeAcceptedAt: current.noticeAcceptedAt,
    submittedAt: current.submittedAt,
  };
  const updated: ApplicationItem = {
    ...current,
    status: 'pending',
    statusKey: 'pending',
    submittedAt: at,
    updatedAt: at,
    version: current.version + 1,
    form,
    noticeVersion: deps.noticeVersion,
    noticeAcceptedAt: at,
    name,
  };
  delete updated.resubmission;
  delete updated.decidedAt;
  try {
    await deps.db.send(
      new TransactWriteCommand({
        TransactItems: [
          {
            Put: {
              TableName: deps.tables.applications,
              Item: updated as unknown as Item,
              // Only the rejected version just read, still open for editing (a reviewer may change the terms meanwhile).
              ConditionExpression: '#status = :rejected AND #version = :version AND #resubmission.#option = :edit',
              ExpressionAttributeNames: { '#status': 'status', '#version': 'version', '#resubmission': 'resubmission', '#option': 'option' },
              ExpressionAttributeValues: { ':rejected': 'rejected', ':version': current.version, ':edit': 'edit' },
            },
          },
          { Put: { TableName: deps.tables.applications, Item: previous, ConditionExpression: 'attribute_not_exists(pk)' } },
          {
            Put: {
              TableName: deps.tables.applications,
              Item: { pk: current.pk, sk: OPEN_SK, applicationSk: current.sk, at },
              ConditionExpression: 'attribute_not_exists(pk)',
            },
          },
        ],
      }),
    );
  } catch (err) {
    if (isCancelled(err)) throw new HttpError(409, 'conflict', 'Your application changed meanwhile. Reload the page and try again.');
    throw err;
  }
  count('event', 'researcher.resubmitted');
  return getApplicationAfterWrite(deps, principal, 200);
}

async function withdraw(deps: ResearcherDeps, principal: Principal): Promise<Result> {
  const records = await loadUser(deps, principal.sub);
  const current = currentApplication(records.apps);
  if (!current || current.status !== 'pending') throw new HttpError(409, 'nothing_pending', 'You have no application waiting for review.');
  const at = new Date(deps.clock()).toISOString();
  const updated: ApplicationItem = { ...current, status: 'withdrawn', statusKey: 'withdrawn', withdrawnAt: at, updatedAt: at };
  try {
    await deps.db.send(
      new TransactWriteCommand({
        TransactItems: [
          {
            Put: {
              TableName: deps.tables.applications,
              Item: updated as unknown as Item,
              ConditionExpression: '#status = :pending AND #version = :version',
              ExpressionAttributeNames: { '#status': 'status', '#version': 'version' },
              ExpressionAttributeValues: { ':pending': 'pending', ':version': current.version },
            },
          },
          {
            Delete: {
              TableName: deps.tables.applications,
              Key: { pk: current.pk, sk: OPEN_SK },
              ConditionExpression: '#applicationSk = :sk',
              ExpressionAttributeNames: { '#applicationSk': 'applicationSk' },
              ExpressionAttributeValues: { ':sk': current.sk },
            },
          },
        ],
      }),
    );
  } catch (err) {
    // Decided by a reviewer meanwhile.
    if (isCancelled(err)) throw new HttpError(409, 'conflict', 'Your application changed meanwhile. Reload the page and try again.');
    throw err;
  }
  return getApplicationAfterWrite(deps, principal, 200);
}

async function getApplicationAfterWrite(deps: ResearcherDeps, principal: Principal, status: number): Promise<Result> {
  const result = await getApplication(deps, principal);
  return { ...result, statusCode: status };
}

// ------------------------------------------------------------ routes

export function researcherRoutes(deps: () => ResearcherDeps): Routes {
  return {
    'GET /api/researcher/application': { auth: 'authenticated', handle: ({ principal }) => getApplication(deps(), principal) },
    'POST /api/researcher/application': {
      auth: 'authenticated',
      handle: ({ principal, body }) => withFieldErrors(() => submit(deps(), principal, body)),
    },
    'PUT /api/researcher/application': {
      auth: 'authenticated',
      handle: ({ principal, body }) => withFieldErrors(() => resubmit(deps(), principal, body)),
    },
    'POST /api/researcher/application/withdraw': { auth: 'authenticated', body: false, handle: ({ principal }) => withdraw(deps(), principal) },
  };
}

/** A form error carries every field's problem, for the form to show beside each field. */
async function withFieldErrors(fn: () => Promise<Result>): Promise<Result> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof FormError) return json(400, { error: err.code, message: err.message, fields: err.fields });
    throw err;
  }
}

export function createHandler(deps: () => ResearcherDeps) {
  return api(researcherRoutes(deps));
}

// ------------------------------------------------------------ wiring

let production: ResearcherDeps | undefined;

function productionDeps(): ResearcherDeps {
  production ??= {
    db: ddb,
    tables: { applications: config.applicationsTable, profile: config.profileTable },
    noticeVersion: config.researcherNoticeVersion,
    clock: Date.now,
    newId: randomUUID,
  };
  return production;
}

export const routes = researcherRoutes(productionDeps);
export const handler = api(routes);
