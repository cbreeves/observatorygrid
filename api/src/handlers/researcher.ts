// Researcher applications (docs/design/researcher-applications.md §5).
// Reached only through the JWE authorizer. The applicant routes are
// `authenticated` and work on the caller's own applications only; the review
// routes (researcher-review.ts) require `researchers:review`, in the route map
// and in code. Item layout: lib/applications.ts.
import { randomUUID } from 'node:crypto';
import { CognitoIdentityProviderClient } from '@aws-sdk/client-cognito-identity-provider';
import { SESv2Client } from '@aws-sdk/client-sesv2';
import { GetCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import {
  type ApplicationItem,
  type Item,
  isCancelled,
  loadUser as loadUserRecords,
  OPEN_SK,
  RESEARCHER,
  type UserRecords,
} from '../lib/applications.ts';
import { sleep } from '../lib/audit-guard.ts';
import { AuthzStore, type DocClient } from '../lib/authz.ts';
import { config } from '../lib/config.ts';
import { HttpError, json, type Result } from '../lib/http.ts';
import { api, type Principal, type Routes } from '../lib/middleware.ts';
import { currentApplication, nextSteps } from '../lib/researcher-application.ts';
import { type ReviewDeps, reviewRoutes, type Sender } from '../lib/researcher-review.ts';
import { ddb } from '../lib/sessions.ts';
import { count } from '../lib/usage.ts';
import { type ApplicationForm, validateApplication } from '../../../shared/researcher-application.ts';

export { type ApplicationItem, OPEN_SK, RESEARCHER } from '../lib/applications.ts';

export interface ResearcherDeps extends ReviewDeps {
  db: DocClient;
  tables: { applications: string; profile: string };
  /** The Researcher Privacy Notice version submissions must have accepted (RESEARCHER_NOTICE_VERSION). */
  noticeVersion: string;
  /** Milliseconds; Date.now in production. */
  clock: () => number;
  newId: () => string;
}

// ------------------------------------------------------------ reads

const loadUser = (deps: ResearcherDeps, sub: string): Promise<UserRecords> => loadUserRecords(deps.db, deps.tables.applications, sub);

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
    username: principal.username,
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
    username: principal.username,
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
    ...reviewRoutes(deps),
    'GET /api/researcher/application': { auth: 'authenticated', flag: 'researchers', handle: ({ principal }) => getApplication(deps(), principal) },
    'POST /api/researcher/application': {
      auth: 'authenticated',
      flag: 'researchers',
      handle: ({ principal, body }) => withFieldErrors(() => submit(deps(), principal, body)),
    },
    'PUT /api/researcher/application': {
      auth: 'authenticated',
      flag: 'researchers',
      handle: ({ principal, body }) => withFieldErrors(() => resubmit(deps(), principal, body)),
    },
    'POST /api/researcher/application/withdraw': { auth: 'authenticated', flag: 'researchers', body: false, handle: ({ principal }) => withdraw(deps(), principal) },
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
    cognito: new CognitoIdentityProviderClient({}) as unknown as Sender,
    userPoolId: config.userPoolId,
    authzTable: config.authzTable,
    store: new AuthzStore({ db: ddb, table: config.authzTable }),
    wait: sleep,
    mailer: {
      client: new SESv2Client({}) as unknown as Sender,
      from: config.emailFrom,
      configurationSet: config.emailConfigurationSet,
      siteOrigin: config.siteOrigin,
    },
  };
  return production;
}

export const routes = researcherRoutes(productionDeps);
export const handler = api(routes);
