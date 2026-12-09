// ApplicationsTable items and reads shared by the applicant routes and the
// review routes of ResearcherFunction (docs/design/researcher-applications.md §6).
//
// All under pk USER#<sub>:
//   APP#<createdAt>#<id>          the application: status, current form, version, notice accepted, ...
//   APP#<createdAt>#<id>#V#<n>    an earlier version of the form, kept on resubmission
//   APP#<createdAt>#<id>#D#<at>   a decision or resubmission change (written by the review routes)
//   OPEN                          present while an application is pending: makes "at most one
//                                 pending application" an atomic condition
import { QueryCommand, type QueryCommandInput } from '@aws-sdk/lib-dynamodb';
import type { DocClient } from './authz.ts';
import type { ApplicationForm } from '../../../shared/researcher-application.ts';
import type { ApplicationStatus, Resubmission } from './researcher-application.ts';

/** The permission (and Cognito group) approval grants (§4). */
export const RESEARCHER = 'researcher';
/** Holders may see the queue, decide applications and change resubmission terms (§4). */
export const RESEARCHERS_REVIEW = 'researchers:review';
export const OPEN_SK = 'OPEN';

export type Item = Record<string, unknown>;

/** The stored application (the APP#<createdAt>#<id> item). */
export interface ApplicationItem {
  pk: string;
  sk: string;
  id: string;
  sub: string;
  /** The applicant's Cognito username, for the Cognito admin calls of the review routes. */
  username?: string;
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

export const APP_SK = /^APP#[^#]+#[^#]+$/;
export const VERSION_SK = /^(APP#[^#]+#[^#]+)#V#(\d+)$/;
export const DECISION_SK = /^(APP#[^#]+#[^#]+)#D#(.+)$/;

export async function queryAll(db: DocClient, input: Omit<QueryCommandInput, 'ExclusiveStartKey'>): Promise<Item[]> {
  const items: Item[] = [];
  let start: Record<string, unknown> | undefined;
  do {
    const page = await db.send(new QueryCommand({ ...input, ExclusiveStartKey: start }));
    items.push(...(page.Items ?? []));
    start = page.LastEvaluatedKey;
  } while (start);
  return items;
}

/** Every item of one user's partition, sorted into applications, versions and decisions. */
export interface UserRecords {
  apps: ApplicationItem[];
  /** Application sk -> its earlier versions. */
  versions: Map<string, Item[]>;
  /** Application sk -> its decisions and resubmission changes. */
  decisions: Map<string, Item[]>;
  open: Item | undefined;
}

export async function loadUser(db: DocClient, table: string, sub: string): Promise<UserRecords> {
  const items = await queryAll(db, {
    TableName: table,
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

/** A conditional write (or transaction) lost to a concurrent change. */
export const isCancelled = (err: unknown) =>
  err instanceof Error && (err.name === 'TransactionCanceledException' || err.name === 'ConditionalCheckFailedException');
