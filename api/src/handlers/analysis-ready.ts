// SPDX-License-Identifier: Apache-2.0
// The "analysis ready" email (docs/design/frame-analysis.md §7; T-082). The analysis tasks run in a VPC without a
// way to SES, so the state machine invokes this function once the analyze task has finished, with the execution's
// input { requestId, responseId } (responseId: the response's own id, its RESP#<key>). It emails the request's owner a
// link only (lib/response-email.ts), once per response: the claim (analysisNotifiedAt) is a conditional update made
// before sending, given back if sending fails so the state machine's retry can send it. A response that is not
// `analyzed` (failed, removed meanwhile) gets no email. Logs carry outcomes and error names only.
import { SESv2Client } from '@aws-sdk/client-sesv2';
import { GetCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { isCancelled } from '../lib/applications.ts';
import type { DocClient } from '../lib/authz.ts';
import { config } from '../lib/config.ts';
import { reqPk, respSk, type Raw } from '../lib/response-files.ts';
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

export interface ReadyResult {
  outcome: ReadyOutcome;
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

export async function notifyAnalysisReady(deps: AnalysisReadyDeps, event: unknown): Promise<ReadyResult> {
  const found = ids(event);
  if (!found) return done('invalid-input');
  const key = { pk: reqPk(found.requestId), sk: respSk(found.key) };
  const response = await get(deps, deps.tables.responses, key);
  if (!response || response.status !== 'analyzed') return done('not-analyzed');
  if (response.analysisNotifiedAt) return done('already-sent');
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
    if (isCancelled(err)) return done('already-sent');
    throw err;
  }
  try {
    const request = await get(deps, deps.tables.requests, { pk: reqPk(found.requestId), sk: 'META' });
    const owner = typeof request?.ownerSub === 'string' ? request.ownerSub : undefined;
    const profile = owner ? await get(deps, deps.tables.profile, { sub: owner }, false) : undefined;
    const address = profile?.email;
    // Nobody to tell: the claim stays, so a retry does not look again.
    if (typeof address !== 'string' || !address) return done('no-address');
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
  return done('sent');
}

function done(outcome: ReadyOutcome): ReadyResult {
  console.log(JSON.stringify({ event: 'analysis-ready', outcome }));
  return { outcome };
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
