// SPDX-License-Identifier: Apache-2.0
// The "analysis ready" step (docs/design/frame-analysis.md §3.5, §7; T-082, T-100). The analysis tasks run in a VPC
// without a way to SES, so the state machine invokes this function once the analyze task has finished, with the
// execution's input { requestId, responseId } (responseId: the response's own id, its RESP#<key>).
//
// 1. The request-fit report and header-consistency checks (shared/responses/fit.ts): computed from the response's
//    analysis rows, the request and the response's night, and stored on the response as `analysisReport` (JSON),
//    every time (a re-run's analysis replaces it). Only while the response is `analyzed`.
// 2. The email: the request's owner gets a link only (lib/response-email.ts), once per response: the claim
//    (analysisNotifiedAt) is a conditional update made before sending, given back if sending fails so the state
//    machine's retry can send it.
// If the report cannot be stored, the email still goes, and the invocation then fails so the retry stores the report
// (the claim keeps the email from going twice). A response that is not `analyzed` (failed, removed meanwhile) gets
// neither. Logs carry outcomes and error names only.
import { SESv2Client } from '@aws-sdk/client-sesv2';
import { GetCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import type { RequestInput } from '../../../shared/requests/index.ts';
import type { ResponseNight } from '../../../shared/responses/model.ts';
import { requestFitReport } from '../../../shared/responses/fit.ts';
import { isCancelled } from '../lib/applications.ts';
import type { DocClient } from '../lib/authz.ts';
import { config } from '../lib/config.ts';
import { analysisPrefix, queryAll, reqPk, respSk, type Raw, type Sender } from '../lib/response-files.ts';
import { analysisReadyEmail } from '../lib/response-email.ts';
import { sendEmail, type Mailer } from '../lib/researcher-email.ts';
import { ID as UUID } from '../lib/requests-store.ts';
import { ddb } from '../lib/sessions.ts';

export interface AnalysisReadyDeps {
  db: DocClient;
  tables: { responses: string; requests: string; profile: string };
  mailer: Mailer;
  clock: () => number;
}

export type ReadyOutcome = 'sent' | 'not-analyzed' | 'already-sent' | 'no-address' | 'invalid-input';

/** `stored`: the report was written; `no-request`: the request is gone, so there is nothing to fit against. */
export type ReportOutcome = 'stored' | 'no-request' | 'status-changed';

export interface ReadyResult {
  outcome: ReadyOutcome;
  report?: ReportOutcome;
}

const ids = (event: unknown): { requestId: string; key: string } | undefined => {
  const e = (event ?? {}) as Raw;
  const requestId = typeof e.requestId === 'string' ? e.requestId : '';
  const key = typeof e.responseId === 'string' ? e.responseId : '';
  return UUID.test(requestId) && UUID.test(key) ? { requestId, key } : undefined;
};

async function get(deps: AnalysisReadyDeps, table: string, key: Raw, consistent = true): Promise<Raw | undefined> {
  const out = (await deps.db.send(new GetCommand({ TableName: table, Key: key, ...(consistent ? { ConsistentRead: true } : {}) }))) as { Item?: Raw };
  return out.Item;
}

/** Every analysis row of the response, parsed (rows that can't be parsed are left out). */
async function analysisRows(deps: AnalysisReadyDeps, requestId: string, key: string): Promise<unknown[]> {
  const items = await queryAll(deps.db as unknown as Sender, {
    TableName: deps.tables.responses,
    KeyConditionExpression: 'pk = :pk AND begins_with(sk, :p)',
    ExpressionAttributeValues: { ':pk': reqPk(requestId), ':p': analysisPrefix(key) },
    ConsistentRead: true,
  });
  const rows: unknown[] = [];
  for (const item of items) {
    if (typeof item.row !== 'string') continue;
    try {
      rows.push(JSON.parse(item.row) as unknown);
    } catch {
      // Never written that way by the analyze task; leave it out.
    }
  }
  return rows;
}

/** Computes and stores the request-fit report (§3.5) and the header-consistency findings (§3.3). */
async function storeReport(deps: AnalysisReadyDeps, found: { requestId: string; key: string }, response: Raw, request: Raw | undefined): Promise<ReportOutcome> {
  const data = request?.data as RequestInput | undefined;
  if (!data || !Array.isArray(data.targets) || !data.time || !Array.isArray(data.requirements)) return 'no-request';
  const rows = await analysisRows(deps, found.requestId, found.key);
  const report = requestFitReport(rows, {
    request: { ...data, publishedAt: typeof request?.publishedAt === 'string' ? request.publishedAt : undefined },
    night: response.night as ResponseNight,
    siteRegion: response.siteRegion as { lat: number; lon: number } | undefined,
    now: deps.clock(),
  });
  try {
    await deps.db.send(
      new UpdateCommand({
        TableName: deps.tables.responses,
        Key: { pk: reqPk(found.requestId), sk: respSk(found.key) },
        UpdateExpression: 'SET analysisReport = :report',
        ConditionExpression: '#s = :analyzed',
        ExpressionAttributeNames: { '#s': 'status' },
        ExpressionAttributeValues: { ':report': JSON.stringify(report), ':analyzed': 'analyzed' },
      }),
    );
  } catch (err) {
    if (isCancelled(err)) return 'status-changed';
    throw err;
  }
  return 'stored';
}

export async function notifyAnalysisReady(deps: AnalysisReadyDeps, event: unknown): Promise<ReadyResult> {
  const found = ids(event);
  if (!found) return done('invalid-input');
  const key = { pk: reqPk(found.requestId), sk: respSk(found.key) };
  const response = await get(deps, deps.tables.responses, key);
  if (!response || response.status !== 'analyzed') return done('not-analyzed');
  const request = await get(deps, deps.tables.requests, { pk: reqPk(found.requestId), sk: 'META' });
  let report: ReportOutcome | undefined;
  try {
    report = await storeReport(deps, found, response, request);
  } catch (err) {
    console.error(JSON.stringify({ event: 'analysis-ready', report: 'error', error: err instanceof Error ? err.name : 'Error' }));
  }
  const outcome = await notify(deps, found, key, response, request);
  if (!report) throw new Error('The request-fit report was not stored.');
  return done(outcome, report);
}

async function notify(deps: AnalysisReadyDeps, found: { requestId: string; key: string }, key: Raw, response: Raw, request: Raw | undefined): Promise<ReadyOutcome> {
  if (response.analysisNotifiedAt) return 'already-sent';
  const at = new Date(deps.clock()).toISOString();
  try {
    await deps.db.send(
      new UpdateCommand({
        TableName: deps.tables.responses,
        Key: key,
        UpdateExpression: 'SET analysisNotifiedAt = :at',
        ConditionExpression: '#s = :analyzed AND attribute_not_exists(analysisNotifiedAt)',
        ExpressionAttributeNames: { '#s': 'status' },
        ExpressionAttributeValues: { ':at': at, ':analyzed': 'analyzed' },
      }),
    );
  } catch (err) {
    if (isCancelled(err)) return 'already-sent';
    throw err;
  }
  try {
    const owner = typeof request?.ownerSub === 'string' ? request.ownerSub : undefined;
    const profile = owner ? await get(deps, deps.tables.profile, { sub: owner }, false) : undefined;
    const address = profile?.email;
    // Nobody to tell: the claim stays, so a retry does not look again.
    if (typeof address !== 'string' || !address) return 'no-address';
    await sendEmail(deps.mailer, address, analysisReadyEmail({ siteOrigin: deps.mailer.siteOrigin, responseId: `${found.requestId}.${found.key}` }));
  } catch (err) {
    // Give the claim back, so the state machine's retry sends it; then fail this invocation.
    await deps.db
      .send(
        new UpdateCommand({
          TableName: deps.tables.responses,
          Key: key,
          UpdateExpression: 'REMOVE analysisNotifiedAt',
          ConditionExpression: 'analysisNotifiedAt = :at',
          ExpressionAttributeValues: { ':at': at },
        }),
      )
      .catch(() => undefined);
    console.error(JSON.stringify({ event: 'analysis-ready', outcome: 'error', error: err instanceof Error ? err.name : 'Error' }));
    throw new Error('The analysis-ready email was not sent.');
  }
  return 'sent';
}

function done(outcome: ReadyOutcome, report?: ReportOutcome): ReadyResult {
  console.log(JSON.stringify({ event: 'analysis-ready', outcome, ...(report ? { report } : {}) }));
  return report ? { outcome, report } : { outcome };
}

let production: AnalysisReadyDeps | undefined;

function productionDeps(): AnalysisReadyDeps {
  production ??= {
    db: ddb,
    tables: { responses: config.responsesTable, requests: config.requestsTable, profile: config.profileTable },
    mailer: { client: new SESv2Client({}), from: config.emailFrom, configurationSet: config.emailConfigurationSet, siteOrigin: config.siteOrigin },
    clock: Date.now,
  };
  return production;
}

export async function handler(event: unknown): Promise<ReadyResult> {
  return notifyAnalysisReady(productionDeps(), event);
}
