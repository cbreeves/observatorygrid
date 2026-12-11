import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AbortMultipartUploadCommand, DeleteObjectCommand } from '@aws-sdk/client-s3';
import { DeleteContactCommand } from '@aws-sdk/client-sesv2';
import { AdminDeleteUserCommand, AdminUserGlobalSignOutCommand } from '@aws-sdk/client-cognito-identity-provider';
import { DeleteCommand, ExecuteStatementCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import type { DocClient } from '../src/lib/authz.ts';
import { ERASED_OBSERVER_NAME, ERASERS, eraseUser, replaceSub, type ErasureDeps, type ErasureSubject } from '../src/lib/erasure.ts';

type Item = Record<string, unknown>;

const SUB = '0f1e2d3c-aaaa-4bbb-8ccc-111111111111';
const OTHER = '9a8b7c6d-dddd-4eee-8fff-222222222222';
/** An applicant whose application the erased user reviewed. */
const THIRD = '5e5e5e5e-eeee-4fff-8aaa-333333333333';
const EMAIL = 'erased@example.test';
const OTHER_EMAIL = 'kept@example.test';
const USER: ErasureSubject = { sub: SUB, username: 'google_1234', email: EMAIL };

const TABLES = { auth: 'auth', profile: 'profile', authz: 'authz', applications: 'applications', equipment: 'equipment', inbox: 'inbox', requests: 'requests', responses: 'responses' };

function awsError(name: string): Error {
  const err = new Error(name);
  err.name = name;
  return err;
}

// ------------------------------------------------------------ fakes (no AWS)

/** A command and the store it went to; faults are injected by matching these. */
interface Call {
  store: 'db' | 'cognito' | 'ses' | 's3';
  cmd: unknown;
}

/**
 * In-memory stores: the three DynamoDB tables (with the indexes erasure
 * queries), Cognito users and the SES contact list. `failOn` makes one
 * matching call throw, after `failAfter` matching calls have succeeded.
 */
class World {
  tables: Record<string, Item[]> = { auth: [], profile: [], authz: [], applications: [], equipment: [], inbox: [], requests: [], responses: [] };
  /** The observations bucket: object keys, and multipart uploads in progress (upload id -> key). */
  objects = new Set<string>();
  multipart = new Map<string, string>();
  cognitoUsers = new Set<string>();
  signedOut: string[] = [];
  contacts = new Set<string>();
  calls: Call[] = [];
  pageSize = 2;
  failOn: ((c: Call) => boolean) | undefined;
  failAfter = 0;
  /** Runs before an UpdateCommand is applied (to simulate a concurrent writer). */
  beforeUpdate: ((input: Item) => void) | undefined;
  /** Runs before a PartiQL statement is applied (to simulate a concurrent writer). */
  beforeStatement: ((input: Item) => void) | undefined;

  constructor() {
    this.seed();
  }

  seed() {
    const t = this.tables;
    t.profile.push({ sub: SUB, email: EMAIL, givenName: 'Ada' }, { sub: OTHER, email: OTHER_EMAIL, givenName: 'Kit' });
    t.auth.push(
      { pk: 'SESSION#a', sub: SUB, username: USER.username },
      { pk: 'SESSION#b', sub: SUB, username: USER.username },
      { pk: 'SESSION#c', sub: SUB, username: USER.username },
      { pk: 'SESSION#o', sub: OTHER, username: 'other' },
      { pk: 'OAUTH#x', codeVerifier: 'v' },
    );
    t.authz.push(
      { pk: `USER#${SUB}`, sk: 'META', tokensValidAfter: 1 },
      { pk: `USER#${SUB}`, sk: 'PERM#admin', grantedAt: '2026-11-01T00:00:00Z', grantedBy: OTHER },
      { pk: `USER#${SUB}`, sk: 'PERM#observations:write', grantedAt: '2026-11-01T00:00:00Z', grantedBy: OTHER },
      { pk: `USER#${OTHER}`, sk: 'PERM#admin', grantedAt: '2026-10-01T00:00:00Z', grantedBy: 'bootstrap' },
      { pk: 'PERM#admin', sk: 'META', description: 'Admin' },
      // Metadata the erased user wrote as an admin, next to metadata others wrote.
      ...METADATA.map((i) => structuredClone(i)),
      // The erased user as actor, as target, as both, and inside before/after.
      audit('2026-11', '2026-11-01T10:00:00.000Z#1', { actorSub: SUB, action: 'permission.create', target: 'PERM#x', after: { description: 'x' } }),
      audit('2026-11', '2026-11-02T10:00:00.000Z#2', {
        actorSub: OTHER,
        action: 'user.permissions.set',
        target: `USER#${SUB}`,
        targetSub: SUB,
        before: { permissions: [] },
        after: { permissions: ['admin'], grantedTo: SUB, notes: [`USER#${SUB}`], bySub: { [SUB]: true } },
      }),
      audit('2026-12', '2026-12-01T10:00:00.000Z#3', { actorSub: SUB, action: 'role.create', target: 'ROLE#r', targetSub: SUB }),
      audit('2026-12', '2026-12-02T10:00:00.000Z#4', { actorSub: SUB, action: 'role.describe', target: 'ROLE#r', before: { description: 'a' }, after: { description: 'b' } }),
      audit('2026-12', '2026-12-04T10:00:00.000Z#6', { actorSub: SUB, action: 'permission.describe', target: 'PERM#y' }),
      audit('2026-12', '2026-12-04T11:00:00.000Z#7', { actorSub: SUB, action: 'role.permissions.set', target: 'ROLE#r' }),
      audit('2026-12', '2026-12-04T12:00:00.000Z#8', { actorSub: SUB, action: 'user.permissions.set', target: `USER#${OTHER}`, targetSub: OTHER }),
      audit('2026-12', '2026-12-04T13:00:00.000Z#9', { actorSub: SUB, action: 'route.permissions.set', target: 'ROUTE#GET /api/y' }),
      audit('2026-12', '2026-12-04T14:00:00.000Z#10', { actorSub: SUB, action: 'flag.set', target: 'FLAG#beta' }),
      // Later overwritten by OTHER (entry #5), and a permission since retired: nothing to rewrite.
      audit('2026-12', '2026-12-02T09:00:00.000Z#11', { actorSub: SUB, action: 'route.permissions.set', target: 'ROUTE#GET /api/x' }),
      audit('2026-12', '2026-12-04T15:00:00.000Z#12', { actorSub: SUB, action: 'permission.retire', target: 'PERM#gone' }),
      // Decisions as a reviewer: on THIRD's application, and on one whose applicant has since been erased.
      audit('2026-12', '2026-12-05T10:00:00.000Z#13', { actorSub: SUB, action: 'researcher.reject', target: 'APPLICATION#app-3', targetSub: THIRD }),
      audit('2026-12', '2026-12-06T10:00:00.000Z#14', { actorSub: SUB, action: 'researcher.resubmission', target: 'APPLICATION#app-3', targetSub: THIRD }),
      audit('2026-12', '2026-12-06T11:00:00.000Z#15', { actorSub: SUB, action: 'researcher.approve', target: 'APPLICATION#app-gone' }),
      // Inbox: a reply the erased user wrote as an admin, an admin opening their message, and a reply to a message since deleted.
      audit('2026-12', '2026-12-07T10:00:00.000Z#16', { actorSub: SUB, action: 'inbox.reply', target: 'MSG#C-BBBBB1', targetSub: OTHER, after: { reply: 'REPLY#2026-12-07T10:00:00.000Z#r2' } }),
      audit('2026-12', '2026-12-07T11:00:00.000Z#17', { actorSub: OTHER, action: 'inbox.open', target: 'MSG#C-AAAAA1', targetSub: SUB, before: { status: 'new' }, after: { status: 'open' } }),
      audit('2026-12', '2026-12-07T12:00:00.000Z#18', { actorSub: SUB, action: 'inbox.reply', target: 'MSG#C-GGGGG1' }),
      // Someone else's entry, which erasure must leave exactly as it is.
      audit('2026-12', '2026-12-03T10:00:00.000Z#5', { actorSub: OTHER, action: 'route.permissions.set', target: 'ROUTE#GET /api/x', before: { permissions: [] } }),
    );
    // Researcher applications: an application, an earlier version, a decision, the pending marker.
    const app = 'APP#2026-12-01T00:00:00.000Z#app-1';
    t.applications.push(
      { pk: `USER#${SUB}`, sk: app, id: 'app-1', sub: SUB, status: 'rejected', form: { institution: 'Erased Lab' } },
      { pk: `USER#${SUB}`, sk: `${app}#V#1`, version: 1, form: { institution: 'Erased Lab' } },
      { pk: `USER#${SUB}`, sk: `${app}#D#2026-12-02T00:00:00.000Z`, decision: 'reject', reviewerSub: OTHER, message: 'm', note: 'n' },
      { pk: `USER#${SUB}`, sk: 'OPEN', applicationSk: app },
      { pk: `USER#${OTHER}`, sk: 'APP#2026-12-03T00:00:00.000Z#app-2', id: 'app-2', sub: OTHER, status: 'pending' },
      ...DECISIONS.map((i) => structuredClone(i)),
    );
    t.inbox.push(...INBOX.map((i) => structuredClone(i)));
    // Equipment: items, a train, a site with its encrypted location, the observer profile.
    t.equipment.push(
      { pk: `USER#${SUB}`, sk: 'ITEM#scope', data: { id: 'scope', kind: 'optics', name: 'Erased scope' } },
      { pk: `USER#${SUB}`, sk: 'ITEM#cam', data: { id: 'cam', kind: 'camera', name: 'Erased camera' } },
      { pk: `USER#${SUB}`, sk: 'TRAIN#t1', data: { id: 't1', name: 'Erased train' }, summary: { focalRatio: 5 } },
      { pk: `USER#${SUB}`, sk: 'SITE#home', data: { id: 'home', name: 'Back garden' }, locationCiphertext: 'Y2lwaGVydGV4dA==' },
      { pk: `USER#${SUB}`, sk: 'PROFILE', data: { aavsoCode: 'XYZ' }, rev: 4 },
      { pk: `USER#${OTHER}`, sk: 'ITEM#scope', data: { id: 'scope', kind: 'optics', name: 'Kept scope' } },
      { pk: `USER#${OTHER}`, sk: 'PROFILE', data: {}, rev: 1 },
    );
    // Science requests: the erased user's request with commitments from others, and another researcher's request
    // with commitments from the erased user and from someone else. Some wait for a re-check and hold what changed
    // (T-132): the erased researcher's request content goes with the request, the erased observer's list with theirs.
    t.requests.push(
      { pk: 'REQ#r1', sk: 'META', id: 'r1', ownerSub: SUB, status: 'published', publishedAt: '2026-12-01T00:00:00.000Z', data: { title: 'Erased request' } },
      { pk: 'REQ#r1', sk: `COMMIT#${OTHER}`, observerSub: OTHER, committedAt: '2026-12-02T00:00:00.000Z', status: 'needs-recheck', recheckSince: '2026-12-04T00:00:00.000Z', recheckChanges: [{ field: 'targets', key: 'Erased target', change: 'added', after: { name: 'Erased target', raDeg: 1, decDeg: 2 } }] },
      { pk: 'REQ#r1', sk: `COMMIT#${THIRD}`, observerSub: THIRD, committedAt: '2026-12-03T00:00:00.000Z', status: 'committed' },
      { pk: 'REQ#r3', sk: 'META', id: 'r3', ownerSub: SUB, status: 'draft', data: { title: 'Erased draft' } },
      { pk: 'REQ#r2', sk: 'META', id: 'r2', ownerSub: OTHER, status: 'published', publishedAt: '2026-12-01T00:00:00.000Z', data: { title: 'Kept request' } },
      { pk: 'REQ#r2', sk: `COMMIT#${SUB}`, observerSub: SUB, committedAt: '2026-12-02T00:00:00.000Z', status: 'needs-recheck', displayName: 'Ada', recheckSince: '2026-12-04T00:00:00.000Z', recheckChanges: [{ field: 'constraints', key: 'darkness', change: 'changed', before: 'nautical', after: 'astronomical' }] },
      { pk: 'REQ#r2', sk: `COMMIT#${THIRD}`, observerSub: THIRD, committedAt: '2026-12-03T00:00:00.000Z', status: 'needs-recheck', recheckSince: '2026-12-04T00:00:00.000Z', recheckChanges: [{ field: 'constraints', key: 'darkness', change: 'changed', before: 'nautical', after: 'astronomical' }] },
    );
    t.responses.push(...RESPONSES.map((i) => structuredClone(i)));
    for (const i of RESPONSES) if (String(i.sk).startsWith('FILE#')) this.objects.add(String(i.s3Key));
    this.multipart.set('mpu-1', String(RESPONSES.find((i) => i.s3UploadId === 'mpu-1')?.s3Key));
    this.objects.add('responses/r2/other-object/kept.fits');
    this.cognitoUsers.add(USER.username).add('other');
    this.contacts.add(EMAIL).add(OTHER_EMAIL);
  }

  deps(overrides: Partial<ErasureDeps> = {}): ErasureDeps {
    let n = 0;
    return {
      cognito: { send: (cmd) => this.cognito(cmd) },
      ses: { send: (cmd) => this.ses(cmd) },
      s3: { send: (cmd) => this.s3(cmd) },
      db: { send: (cmd: unknown) => this.db(cmd) } as unknown as DocClient,
      userPoolId: 'pool',
      contactList: 'list',
      bucket: 'observations',
      tables: TABLES,
      newPseudonym: () => `deleted-user-test-${++n}`,
      clock: () => Date.parse('2026-12-09T00:00:00Z'),
      ...overrides,
    };
  }

  #record(call: Call) {
    this.calls.push(call);
    if (this.failOn?.(call)) {
      if (this.failAfter-- <= 0) {
        this.failOn = undefined;
        throw awsError('ServiceUnavailable');
      }
    }
  }

  async cognito(cmd: unknown): Promise<unknown> {
    this.#record({ store: 'cognito', cmd });
    const { Username } = (cmd as { input: { Username: string } }).input;
    if (!this.cognitoUsers.has(Username)) throw awsError('UserNotFoundException');
    if (cmd instanceof AdminUserGlobalSignOutCommand) this.signedOut.push(Username);
    else if (cmd instanceof AdminDeleteUserCommand) this.cognitoUsers.delete(Username);
    else throw new Error(`unexpected Cognito command ${(cmd as object).constructor.name}`);
    return {};
  }

  async ses(cmd: unknown): Promise<unknown> {
    this.#record({ store: 'ses', cmd });
    assert.ok(cmd instanceof DeleteContactCommand);
    const { EmailAddress } = cmd.input;
    if (!this.contacts.delete(String(EmailAddress))) throw awsError('NotFoundException');
    return {};
  }

  /** Deletes objects and aborts multipart uploads; never reads (the auth function cannot). */
  async s3(cmd: unknown): Promise<unknown> {
    this.#record({ store: 's3', cmd });
    const input = (cmd as { input: Item }).input;
    assert.equal(input.Bucket, 'observations');
    assert.match(String(input.Key), /^responses\//);
    if (cmd instanceof DeleteObjectCommand) {
      this.objects.delete(String(input.Key));
      return {};
    }
    if (cmd instanceof AbortMultipartUploadCommand) {
      if (this.multipart.get(String(input.UploadId)) !== input.Key) throw awsError('NoSuchUpload');
      this.multipart.delete(String(input.UploadId));
      return {};
    }
    throw new Error(`unexpected S3 command ${(cmd as object).constructor.name}`);
  }

  keyOf(table: string): string[] {
    return table === 'profile' ? ['sub'] : table === 'auth' ? ['pk'] : ['pk', 'sk'];
  }

  find(table: string, key: Item): Item | undefined {
    return this.tables[table].find((i) => this.keyOf(table).every((k) => i[k] === key[k]));
  }

  async db(cmd: unknown): Promise<unknown> {
    this.#record({ store: 'db', cmd });
    const input = (cmd as { input: Item }).input;
    if (cmd instanceof ExecuteStatementCommand) {
      this.beforeStatement?.(input);
      return this.statement(input);
    }
    const table = String(input.TableName);
    assert.ok(this.tables[table], `unknown table ${table}`);
    if (cmd instanceof QueryCommand) return this.query(table, input);
    if (cmd instanceof DeleteCommand) {
      const key = input.Key as Item;
      assert.deepEqual(Object.keys(key).sort(), this.keyOf(table).sort(), 'delete by the full key');
      const old = this.find(table, key);
      this.tables[table] = this.tables[table].filter((i) => !this.keyOf(table).every((k) => i[k] === key[k]));
      return input.ReturnValues === 'ALL_OLD' && old ? { Attributes: structuredClone(old) } : {};
    }
    if (cmd instanceof UpdateCommand) {
      this.beforeUpdate?.(input);
      return this.update(table, input);
    }
    throw new Error(`unexpected command ${(cmd as object).constructor.name}`);
  }

  query(table: string, input: Item) {
    const values = input.ExpressionAttributeValues as Item;
    const names = (input.ExpressionAttributeNames ?? {}) as Record<string, string>;
    const expr = String(input.KeyConditionExpression);
    let matches: Item[];
    let order: (i: Item) => string;
    const index = input.IndexName as string | undefined;
    if (index) {
      const indexed: Record<string, string> = {
        'auth/by-sub': 'sub',
        'authz/audit-by-actor': 'actorSub',
        'authz/audit-by-target': 'targetSub',
        'applications/by-id': 'id',
        'inbox/by-sender': 'senderSub',
        'requests/by-owner': 'ownerSub',
        'requests/by-observer': 'observerSub',
        'responses/by-observer': 'observerSub',
      };
      const attr = indexed[`${table}/${index}`];
      assert.ok(attr, `unexpected index ${table}/${index}`);
      const m = /^(#?\w+) = (:\w+)$/.exec(expr);
      assert.ok(m && (names[m[1]] ?? m[1]) === attr, `unexpected ${index} condition ${expr}`);
      matches = this.tables[table].filter((i) => i[attr] !== undefined && i[attr] === values[m[2]]);
      order = (i) => String(i.sk ?? i.pk);
      // KEYS_ONLY projections: the table key and the index key (ResponsesTable's by-observer projects ALL).
      const keep = [...this.keyOf(table), attr];
      matches = table === 'responses' ? matches.map((i) => structuredClone(i)) : matches.map((i) => Object.fromEntries(keep.filter((k) => k in i).map((k) => [k, i[k]])));
    } else {
      assert.ok(['authz', 'applications', 'equipment', 'inbox', 'requests', 'responses'].includes(table), `unexpected query on ${table}`);
      const m = /^pk = (:\w+)(?: AND (?:sk = (:\w+)|begins_with\(sk, (:\w+)\)))?$/.exec(expr);
      assert.ok(m, `unexpected condition ${expr}`);
      matches = this.tables[table].filter(
        (i) => i.pk === values[m[1]] && (!m[2] || i.sk === values[m[2]]) && (!m[3] || String(i.sk).startsWith(String(values[m[3]]))),
      );
      order = (i) => String(i.sk);
      if (input.ProjectionExpression) {
        const keep = String(input.ProjectionExpression).split(/,\s*/);
        matches = matches.map((i) => Object.fromEntries(keep.map((k) => [k, i[k]])));
      } else {
        matches = matches.map((i) => structuredClone(i));
      }
    }
    matches.sort((a, b) => order(a).localeCompare(order(b)));
    const startKey = input.ExclusiveStartKey as Item | undefined;
    const keyAttrs = this.keyOf(table);
    const start = startKey ? matches.findIndex((i) => keyAttrs.every((k) => i[k] === startKey[k])) + 1 : 0;
    const page = matches.slice(start, start + this.pageSize);
    const more = start + this.pageSize < matches.length;
    return { Items: page, LastEvaluatedKey: more ? Object.fromEntries(keyAttrs.map((k) => [k, page[page.length - 1][k]])) : undefined };
  }

  update(table: string, input: Item) {
    const key = input.Key as Item;
    const names = (input.ExpressionAttributeNames ?? {}) as Record<string, string>;
    const values = input.ExpressionAttributeValues as Item;
    const expr = String(input.UpdateExpression);
    const name = (token: string) => names[token] ?? token;
    let item = this.find(table, key);

    if (input.ConditionExpression) {
      for (const part of String(input.ConditionExpression).split(' AND ')) {
        let m: RegExpExecArray | null;
        if ((m = /^attribute_exists\((#?\w+)\)$/.exec(part))) {
          if (!item || item[name(m[1])] === undefined) throw awsError('ConditionalCheckFailedException');
        } else if ((m = /^attribute_not_exists\((#?\w+)\)$/.exec(part))) {
          if (item && item[name(m[1])] !== undefined) throw awsError('ConditionalCheckFailedException');
        } else if ((m = /^(#?\w+) = (:\w+)$/.exec(part))) {
          if (!item || item[name(m[1])] !== values[m[2]]) throw awsError('ConditionalCheckFailedException');
        } else {
          throw new Error(`unexpected condition ${part}`);
        }
      }
    }
    if (!item) {
      item = { ...key };
      this.tables[table].push(item);
    }
    assert.ok(expr.startsWith('SET '), `unexpected update ${expr}`);
    for (const assignment of expr.slice(4).split(/,\s*(?![^(]*\))/)) {
      let m: RegExpExecArray | null;
      if ((m = /^(#?\w+) = if_not_exists\((#?\w+), (:\w+)\)$/.exec(assignment))) {
        assert.equal(m[1], m[2]);
        if (item[name(m[1])] === undefined) item[name(m[1])] = values[m[3]];
      } else if ((m = /^(#?\w+) = (#?\w+) \+ (:\w+)$/.exec(assignment))) {
        assert.equal(m[1], m[2]);
        item[name(m[1])] = Number(item[name(m[1])] ?? 0) + Number(values[m[3]]);
      } else if ((m = /^(#?\w+) = (:\w+)$/.exec(assignment))) {
        item[name(m[1])] = structuredClone(values[m[2]]);
      } else {
        throw new Error(`unexpected assignment ${assignment}`);
      }
    }
    return input.ReturnValues === 'ALL_NEW' ? { Attributes: { ...item } } : {};
  }

  /**
   * PartiQL UPDATE, only in the one shape erasure uses, and only within what
   * the auth function's IAM policy allows (api.yaml ErasureMetadataRewrite,
   * ErasureReviewerRewrite). Like DynamoDB, it never creates an item: a WHERE
   * that matches nothing is a ConditionalCheckFailedException.
   */
  statement(input: Item) {
    const two = /^UPDATE "(\w+)" SET "(\w+)" = \? SET "(\w+)" = \? WHERE "pk" = \? AND "sk" = \? AND "(\w+)" = \?$/.exec(String(input.Statement));
    if (two) return this.statement2(two, input.Parameters as unknown[]);
    const m = /^UPDATE "(\w+)" SET "(\w+)" = \? WHERE "pk" = \? AND "sk" = \? AND "(\w+)" = \?$/.exec(String(input.Statement));
    assert.ok(m, `unexpected statement ${input.Statement}`);
    const [, table, attr, whereAttr] = m;
    assert.equal(attr, whereAttr);
    const [value, pk, sk, old] = input.Parameters as unknown[];
    const allowed: Record<string, { prefixes: string[]; attributes: string[] }> = {
      authz: { prefixes: ['PERM#', 'ROLE#', 'USER#', 'ROUTE#', 'FLAG#'], attributes: ['createdBy', 'grantedBy', 'updatedBy'] },
      applications: { prefixes: ['USER#'], attributes: ['reviewerSub'] },
      inbox: { prefixes: ['MSG#'], attributes: ['authorSub'] },
      // The observer's comments on a response they keep (api.yaml ErasureCommentsRewrite).
      responses: { prefixes: ['REQ#'], attributes: ['authorSub'] },
    };
    assert.ok(allowed[table], `no rewrite allowed on ${table}`);
    assert.ok(allowed[table].prefixes.some((p) => String(pk).startsWith(p)), `no rewrite allowed in ${String(pk)}`);
    assert.ok(allowed[table].attributes.includes(attr), `no rewrite allowed of ${attr}`);
    const item = this.find(table, { pk, sk });
    if (!item || item[attr] !== old) throw awsError('ConditionalCheckFailedException');
    item[attr] = value;
    return { Items: [] };
  }

  /** The responses eraser's shape: observerSub and observerName of a REQ# response (api.yaml ErasureResponsesRewrite). */
  statement2(m: RegExpExecArray, params: unknown[]) {
    const [, table, attr1, attr2, whereAttr] = m;
    assert.equal(table, 'responses', `no two-attribute rewrite allowed on ${table}`);
    assert.deepEqual([attr1, attr2, whereAttr], ['observerSub', 'observerName', 'observerSub']);
    const [sub, name, pk, sk, old] = params;
    assert.ok(String(pk).startsWith('REQ#'));
    const item = this.find(table, { pk, sk });
    if (!item || item.observerSub !== old) throw awsError('ConditionalCheckFailedException');
    item.observerSub = sub;
    item.observerName = name;
    return { Items: [] };
  }

  auditEntries(): Item[] {
    return this.tables.authz.filter((i) => String(i.pk).startsWith('AUDIT#')).sort((a, b) => String(a.sk).localeCompare(String(b.sk)));
  }

  /** Everything the stores hold, as text (to check that no trace of a value is left anywhere). */
  dump(): string {
    return JSON.stringify({ tables: this.tables, cognito: [...this.cognitoUsers], contacts: [...this.contacts], objects: [...this.objects], multipart: [...this.multipart] });
  }
}

function audit(month: string, sk: string, fields: Item): Item {
  return { pk: `AUDIT#${month}`, sk, at: sk.slice(0, 24), ...fields };
}

const AT = '2026-12-04T10:00:00Z';
/** AuthzTable items with createdBy/grantedBy/updatedBy, some written by the erased user. */
const METADATA: Item[] = [
  { pk: 'PERM#x', sk: 'META', description: 'x', createdAt: AT, createdBy: SUB, updatedAt: AT, updatedBy: OTHER },
  { pk: 'PERM#y', sk: 'META', description: 'y', createdAt: AT, createdBy: OTHER, updatedAt: AT, updatedBy: SUB },
  { pk: 'ROLE#r', sk: 'PERM#x', grantedAt: AT, grantedBy: SUB },
  { pk: 'ROLE#r', sk: 'PERM#admin', grantedAt: AT, grantedBy: OTHER },
  { pk: `USER#${OTHER}`, sk: 'PERM#x', grantedAt: AT, grantedBy: SUB },
  { pk: 'ROUTE#GET /api/y', sk: 'META', permissions: new Set(['x']), updatedAt: AT, updatedBy: SUB },
  { pk: 'ROUTE#GET /api/x', sk: 'META', permissions: new Set(['admin']), updatedAt: AT, updatedBy: OTHER },
  { pk: 'FLAG#beta', sk: 'META', state: 'roles', roles: new Set(['r']), updatedAt: AT, updatedBy: SUB },
];

/**
 * ResponsesTable: the erased user's submitted response (kept, pseudonymized) and unsubmitted one (deleted, with a
 * file, an upload in progress and a comment) to OTHER's request r2; OTHER's response to the erased researcher's
 * request r1 (deleted, OTHER's quota released); THIRD's response to r2 (kept); both observers' quota items.
 */
const RESPONSES: Item[] = [
  { pk: 'REQ#r2', sk: 'RESP#s1', id: 's1', requestId: 'r2', observerSub: SUB, observerName: 'Ada Erased', status: 'submitted', createdAt: '2026-12-03T00:00:00.000Z', submittedAt: '2026-12-04T00:00:00.000Z', bytes: 100, fileCount: 1 },
  { pk: 'REQ#r2', sk: 'FILE#s1#f1', id: 'f1', responseId: 's1', name: 'm57.fits', bytes: 100, s3Key: 'responses/r2/s1/science/M 57/f1-m57.fits' },
  { pk: 'REQ#r2', sk: 'RESP#s2', id: 's2', requestId: 'r2', observerSub: SUB, observerName: 'Ada Erased', status: 'licensed', createdAt: '2026-12-05T00:00:00.000Z', bytes: 50, fileCount: 1, uploads: 1 },
  { pk: 'REQ#r2', sk: 'FILE#s2#f2', id: 'f2', responseId: 's2', name: 'dark.fits', bytes: 50, s3Key: 'responses/r2/s2/dark/_/f2-dark.fits' },
  { pk: 'REQ#r2', sk: 'UPLOAD#s2#u1', id: 'u1', responseId: 's2', kind: 'multipart', s3UploadId: 'mpu-1', bytes: 70, createdAt: '2026-12-05T01:00:00.000Z', s3Key: 'responses/r2/s2/science/M 57/f9-big.fits' },
  { pk: 'REQ#r2', sk: 'CMT#s2#2026-12-05T01:00:00.000Z#c1', authorSub: SUB, text: 'draft note' },
  { pk: 'REQ#r2', sk: 'CMT#s1#0000000000001#c2', id: 'c2', authorSub: SUB, role: 'observer', text: 'my reply' },
  { pk: 'REQ#r2', sk: 'CMT#s1#0000000000002#c3', id: 'c3', authorSub: OTHER, role: 'researcher', text: 'their question' },
  { pk: 'REQ#r1', sk: 'RESP#o1', id: 'o1', requestId: 'r1', observerSub: OTHER, observerName: 'Kit', status: 'submitted', createdAt: '2026-12-03T00:00:00.000Z', bytes: 200, fileCount: 1 },
  { pk: 'REQ#r1', sk: 'FILE#o1#f3', id: 'f3', responseId: 'o1', name: 'flat.fits', bytes: 200, s3Key: 'responses/r1/o1/flat/R/f3-flat.fits' },
  { pk: 'REQ#r2', sk: 'RESP#t1', id: 't1', requestId: 'r2', observerSub: THIRD, observerName: 'Third', status: 'submitted', createdAt: '2026-12-03T00:00:00.000Z', bytes: 0, fileCount: 0 },
  { pk: `OBS#${SUB}`, sk: 'QUOTA', usedBytes: 220, storedBytes: 150, reservedBytes: 70 },
  { pk: `OBS#${OTHER}`, sk: 'QUOTA', usedBytes: 1000, storedBytes: 1000, reservedBytes: 0 },
];

const APP3 = 'APP#2026-12-04T00:00:00.000Z#app-3';
/** THIRD's application with decisions by the erased user and by OTHER. */
const DECISIONS: Item[] = [
  { pk: `USER#${THIRD}`, sk: APP3, id: 'app-3', sub: THIRD, status: 'rejected' },
  { pk: `USER#${THIRD}`, sk: `${APP3}#D#2026-12-05T10:00:00.000Z`, at: '2026-12-05T10:00:00.000Z', decision: 'reject', reviewerSub: SUB, message: 'm', note: 'n' },
  { pk: `USER#${THIRD}`, sk: `${APP3}#D#2026-12-06T10:00:00.000Z`, at: '2026-12-06T10:00:00.000Z', decision: 'resubmission', reviewerSub: SUB, resubmission: 'edit' },
  { pk: `USER#${THIRD}`, sk: `${APP3}#D#2026-12-07T10:00:00.000Z`, at: '2026-12-07T10:00:00.000Z', decision: 'resubmission', reviewerSub: OTHER, resubmission: 'banned' },
];

/**
 * InboxTable: two messages the erased user sent signed in (one with a reply), one OTHER sent with
 * replies by the erased user (as an admin) and by OTHER, and one sent signed out (kept: not linkable).
 */
const INBOX: Item[] = [
  { pk: 'MSG#C-AAAAA1', sk: 'META', id: 'C-AAAAA1', status: 'open', email: EMAIL, message: 'help me', senderSub: SUB, senderKind: 'account', createdAt: '2026-12-06T00:00:00.000Z' },
  { pk: 'MSG#C-AAAAA1', sk: 'REPLY#2026-12-07T00:00:00.000Z#r1', body: 'answer', authorSub: OTHER },
  { pk: 'MSG#C-AAAAA2', sk: 'META', id: 'C-AAAAA2', status: 'new', email: EMAIL, message: 'again', senderSub: SUB, senderKind: 'account', createdAt: '2026-12-06T01:00:00.000Z' },
  { pk: 'MSG#C-BBBBB1', sk: 'META', id: 'C-BBBBB1', status: 'open', email: OTHER_EMAIL, message: 'hi', senderSub: OTHER, senderKind: 'account', createdAt: '2026-12-06T02:00:00.000Z' },
  { pk: 'MSG#C-BBBBB1', sk: 'REPLY#2026-12-07T10:00:00.000Z#r2', body: 'from the erased admin', authorSub: SUB },
  { pk: 'MSG#C-BBBBB1', sk: 'REPLY#2026-12-08T10:00:00.000Z#r3', body: 'from another admin', authorSub: OTHER },
  { pk: 'MSG#C-CCCCC1', sk: 'META', id: 'C-CCCCC1', status: 'new', email: 'anon@example.test', message: 'anon', senderKind: 'anonymous', createdAt: '2026-12-06T03:00:00.000Z' },
];

/** `item` as erasure should leave it: the erased user's sub replaced by `pseudonym` in `attributes` only. */
function expected(item: Item, pseudonym: string): Item {
  const out = structuredClone(item);
  for (const attr of ['createdBy', 'grantedBy', 'updatedBy', 'reviewerSub', 'authorSub']) if (out[attr] === SUB) out[attr] = pseudonym;
  return out;
}

/** Reads each store the way the application does, for one user. */
async function lookups(w: World, sub: string, username: string, email: string) {
  const db = w.deps().db;
  const queryAll = async (input: Item) => {
    const out: Item[] = [];
    let start: Item | undefined;
    do {
      const page = (await db.send(new QueryCommand({ ...input, ExclusiveStartKey: start } as never))) as { Items?: Item[]; LastEvaluatedKey?: Item };
      out.push(...(page.Items ?? []));
      start = page.LastEvaluatedKey;
    } while (start);
    return out;
  };
  return {
    profile: w.find('profile', { sub }),
    sessions: await queryAll({ TableName: 'auth', IndexName: 'by-sub', KeyConditionExpression: 'sub = :s', ExpressionAttributeValues: { ':s': sub } }),
    authzUser: await queryAll({ TableName: 'authz', KeyConditionExpression: 'pk = :pk', ExpressionAttributeValues: { ':pk': `USER#${sub}` } }),
    applications: await queryAll({ TableName: 'applications', KeyConditionExpression: 'pk = :pk', ExpressionAttributeValues: { ':pk': `USER#${sub}` } }),
    inboxSent: await queryAll({ TableName: 'inbox', IndexName: 'by-sender', KeyConditionExpression: 'senderSub = :s', ExpressionAttributeValues: { ':s': sub } }),
    equipment: await queryAll({ TableName: 'equipment', KeyConditionExpression: 'pk = :pk', ExpressionAttributeValues: { ':pk': `USER#${sub}` } }),
    requests: await queryAll({ TableName: 'requests', IndexName: 'by-owner', KeyConditionExpression: 'ownerSub = :s', ExpressionAttributeValues: { ':s': sub } }),
    commitments: await queryAll({ TableName: 'requests', IndexName: 'by-observer', KeyConditionExpression: 'observerSub = :s', ExpressionAttributeValues: { ':s': sub } }),
    responses: await queryAll({ TableName: 'responses', IndexName: 'by-observer', KeyConditionExpression: 'observerSub = :s', ExpressionAttributeValues: { ':s': sub } }),
    quota: w.find('responses', { pk: `OBS#${sub}`, sk: 'QUOTA' }),
    auditAsActor: await queryAll({ TableName: 'authz', IndexName: 'audit-by-actor', KeyConditionExpression: 'actorSub = :s', ExpressionAttributeValues: { ':s': sub } }),
    auditAsTarget: await queryAll({ TableName: 'authz', IndexName: 'audit-by-target', KeyConditionExpression: 'targetSub = :s', ExpressionAttributeValues: { ':s': sub } }),
    pendingPseudonym: w.find('auth', { pk: `ERASURE#${sub}` }),
    cognitoUser: w.cognitoUsers.has(username),
    contact: w.contacts.has(email),
  };
}

function assertErased(w: World, before: Item[]) {
  return async () => {
    const found = await lookups(w, SUB, USER.username, EMAIL);
    assert.deepEqual(found, {
      profile: undefined,
      sessions: [],
      authzUser: [],
      applications: [],
      inboxSent: [],
      equipment: [],
      requests: [],
      commitments: [],
      responses: [],
      quota: undefined,
      auditAsActor: [],
      auditAsTarget: [],
      pendingPseudonym: undefined,
      cognitoUser: false,
      contact: false,
    });
    assert.ok(!w.dump().includes(SUB), 'the sub is gone from every store');
    assert.ok(!w.dump().includes(EMAIL), 'the email is gone from every store');
    assert.deepEqual(w.signedOut.at(-1), USER.username, 'signed out before deletion');

    // Audit entries are kept, with their action and time.
    const after = w.auditEntries();
    assert.equal(after.length, before.length);
    for (const [i, entry] of after.entries()) {
      assert.equal(entry.pk, before[i].pk);
      assert.equal(entry.sk, before[i].sk);
      assert.equal(entry.at, before[i].at);
      assert.equal(entry.action, before[i].action);
    }
  };
}

async function assertOtherUserUntouched(w: World) {
  const other = await lookups(w, OTHER, 'other', OTHER_EMAIL);
  assert.equal(other.profile?.email, OTHER_EMAIL);
  assert.deepEqual(other.sessions.map((s) => s.pk), ['SESSION#o']);
  assert.deepEqual(other.authzUser.map((i) => i.sk), ['PERM#admin', 'PERM#x']);
  assert.deepEqual(other.applications.map((i) => i.id), ['app-2']);
  assert.deepEqual(other.inboxSent.map((i) => i.pk), ['MSG#C-BBBBB1']);
  assert.deepEqual(
    w.tables.inbox.filter((i) => i.pk === 'MSG#C-BBBBB1').map((i) => i.sk),
    ['META', 'REPLY#2026-12-07T10:00:00.000Z#r2', 'REPLY#2026-12-08T10:00:00.000Z#r3'],
    'replies to other people\'s messages stay',
  );
  assert.ok(w.find('inbox', { pk: 'MSG#C-CCCCC1', sk: 'META' }), 'messages sent signed out stay (retention)');
  assert.deepEqual(other.equipment.map((i) => i.sk), ['ITEM#scope', 'PROFILE']);
  assert.deepEqual(other.requests.map((i) => i.pk), ['REQ#r2']);
  // OTHER's only commitment was to the erased researcher's request, which went with it.
  assert.deepEqual(other.commitments, []);
  assert.deepEqual(w.tables.requests.map((i) => `${i.pk} ${i.sk}`).sort(), ['REQ#r2 COMMIT#' + THIRD, 'REQ#r2 META']);
  assert.ok(!JSON.stringify(w.tables.requests).includes('Erased target'), 'the erased request\'s changes went with it');
  assert.deepEqual(w.find('requests', { pk: 'REQ#r2', sk: `COMMIT#${THIRD}` })?.recheckChanges, [{ field: 'constraints', key: 'darkness', change: 'changed', before: 'nautical', after: 'astronomical' }], 'another observer\'s re-check stays');
  // Responses: OTHER's to the erased researcher's request went with it, and OTHER's quota got the space back;
  // THIRD's response and the erased observer's submitted one stay.
  assert.deepEqual(other.responses, []);
  assert.deepEqual(other.quota, { pk: `OBS#${OTHER}`, sk: 'QUOTA', usedBytes: 800, storedBytes: 800, reservedBytes: 0 });
  assert.deepEqual(w.tables.responses.map((i) => `${i.pk} ${i.sk}`).sort(), [`OBS#${OTHER} QUOTA`, 'REQ#r2 CMT#s1#0000000000001#c2', 'REQ#r2 CMT#s1#0000000000002#c3', 'REQ#r2 FILE#s1#f1', 'REQ#r2 RESP#s1', 'REQ#r2 RESP#t1']);
  assert.deepEqual([...w.objects].sort(), ['responses/r2/other-object/kept.fits', 'responses/r2/s1/science/M 57/f1-m57.fits']);
  assert.deepEqual([...w.multipart], []);
  assert.equal(other.cognitoUser, true);
  assert.equal(other.contact, true);
  assert.deepEqual(w.find('authz', { pk: 'AUDIT#2026-12', sk: '2026-12-03T10:00:00.000Z#5' }), {
    pk: 'AUDIT#2026-12',
    sk: '2026-12-03T10:00:00.000Z#5',
    at: '2026-12-03T10:00:00.000Z',
    actorSub: OTHER,
    action: 'route.permissions.set',
    target: 'ROUTE#GET /api/x',
    before: { permissions: [] },
  });
  assert.ok(w.find('auth', { pk: 'OAUTH#x' }), 'unrelated records stay');
}

function pseudonymsIn(w: World): Set<string> {
  return new Set(w.dump().match(/deleted-user-[\w-]+/g) ?? []);
}

// ------------------------------------------------------------ tests

test('the erasers run in a fixed order', async () => {
  assert.deepEqual(
    ERASERS.map((e) => e.name),
    ['authz-user', 'authz-metadata', 'reviewer-decisions', 'inbox', 'responses', 'audit-pseudonymize', 'email-contact', 'profile', 'researcher-applications', 'equipment', 'requests', 'commitments', 'cognito-user', 'sessions'],
  );
  assert.ok(Object.isFrozen(ERASERS));

  // And eraseUser calls them in that order: the calls only one eraser makes.
  // Audit reads and the pending pseudonym are shared by several, so skipped.
  const w = new World();
  await eraseUser(USER, w.deps());
  const stage = (c: Call): string | undefined => {
    const input = (c.cmd as { input: Item }).input;
    if (c.store === 'ses') return 'email-contact';
    if (c.store === 'cognito') return 'cognito-user';
    if (c.store === 's3') return 'responses';
    if (c.cmd instanceof ExecuteStatementCommand) {
      const statement = String(input.Statement);
      if (statement.includes('"responses"')) return 'responses';
      return statement.includes('"inbox"') ? 'inbox' : statement.includes('"applications"') ? 'reviewer-decisions' : 'authz-metadata';
    }
    if (input.TableName === 'responses') return 'responses';
    // The researcher's requests are found by-owner by two erasers (responses, then requests).
    if (input.TableName === 'requests' && input.IndexName === 'by-owner') return undefined;
    if (input.TableName === 'inbox') return 'inbox';
    if (input.TableName === 'profile') return 'profile';
    if (input.TableName === 'equipment') return 'equipment';
    if (input.TableName === 'requests') {
      const commitment = input.IndexName === 'by-observer' || (c.cmd instanceof DeleteCommand && (input.Key as Item).sk === `COMMIT#${SUB}`);
      return commitment ? 'commitments' : 'requests';
    }
    if (input.TableName === 'applications') {
      return input.IndexName === 'by-id' || String(input.KeyConditionExpression).includes('begins_with') ? 'reviewer-decisions' : 'researcher-applications';
    }
    const key = input.Key as Item | undefined;
    if (input.TableName === 'auth') {
      if (input.IndexName === 'by-sub' || String(key?.pk).startsWith('SESSION#')) return 'sessions';
      return c.cmd instanceof DeleteCommand ? 'audit-pseudonymize' : undefined;
    }
    if (c.cmd instanceof UpdateCommand) return 'audit-pseudonymize';
    if (c.cmd instanceof DeleteCommand) return 'authz-user';
    if (input.IndexName) return undefined;
    const pk = String((input.ExpressionAttributeValues as Item)[':pk']);
    if (pk.startsWith('AUDIT#')) return undefined;
    return pk === `USER#${SUB}` ? 'authz-user' : 'authz-metadata';
  };
  const seen: string[] = [];
  for (const c of w.calls) {
    const s = stage(c);
    if (s && seen.at(-1) !== s) seen.push(s);
  }
  assert.deepEqual(seen, ERASERS.map((e) => e.name));
});

test('the requests eraser deletes the META item last, so a retry still finds the request', async () => {
  const w = new World();
  await eraseUser(USER, w.deps());
  const r1 = w.calls
    .filter((c) => c.cmd instanceof DeleteCommand && (c.cmd.input as Item).TableName === 'requests' && ((c.cmd.input as Item).Key as Item).pk === 'REQ#r1')
    .map((c) => ((c.cmd as DeleteCommand).input.Key as Item).sk);
  assert.deepEqual(r1, [...[`COMMIT#${OTHER}`, `COMMIT#${THIRD}`].sort(), 'META']);
});

test('after eraseUser no store returns anything for the sub; audit entries keep action and time', async () => {
  const w = new World();
  const before = structuredClone(w.auditEntries());
  await eraseUser(USER, w.deps());
  await assertErased(w, before)();
  await assertOtherUserUntouched(w);
});

test('one pseudonym replaces the sub across all entries and fields', async () => {
  const w = new World();
  await eraseUser(USER, w.deps());
  assert.deepEqual([...pseudonymsIn(w)], ['deleted-user-test-1']);
  const p = 'deleted-user-test-1';
  const byId = (n: string) => w.auditEntries().find((e) => String(e.sk).endsWith(`#${n}`));
  assert.equal(byId('1')?.actorSub, p);
  assert.deepEqual(byId('2'), {
    pk: 'AUDIT#2026-11',
    sk: '2026-11-02T10:00:00.000Z#2',
    at: '2026-11-02T10:00:00.000Z',
    actorSub: OTHER,
    action: 'user.permissions.set',
    target: `USER#${p}`,
    targetSub: p,
    before: { permissions: [] },
    after: { permissions: ['admin'], grantedTo: p, notes: [`USER#${p}`], bySub: { [p]: true } },
  });
  assert.equal(byId('3')?.actorSub, p);
  assert.equal(byId('3')?.targetSub, p);
  assert.deepEqual(byId('4')?.before, { description: 'a' });
});

test('the default pseudonym is deleted-user-<random id>, new for each erasure', async () => {
  const ids: string[] = [];
  for (let i = 0; i < 2; i++) {
    const w = new World();
    await eraseUser(USER, w.deps({ newPseudonym: undefined }));
    const found = [...pseudonymsIn(w)];
    assert.equal(found.length, 1);
    assert.match(found[0], /^deleted-user-[0-9a-f-]{36}$/);
    ids.push(found[0]);
  }
  assert.notEqual(ids[0], ids[1]);
});

// One fault per eraser, each after some of its work is done where it has more
// than one step. The retry runs eraseUser from the start.
const FAULTS: Record<string, { when: (c: Call) => boolean; after?: number }> = {
  'authz-user': { when: (c) => c.cmd instanceof DeleteCommand && String((c.cmd.input.Key as Item).pk).startsWith('USER#'), after: 1 },
  'authz-metadata': { when: (c) => c.cmd instanceof ExecuteStatementCommand && String(c.cmd.input.Statement).includes('"authz"'), after: 2 },
  'reviewer-decisions': { when: (c) => c.cmd instanceof ExecuteStatementCommand && String(c.cmd.input.Statement).includes('"applications"'), after: 1 },
  inbox: { when: (c) => c.cmd instanceof DeleteCommand && c.cmd.input.TableName === 'inbox', after: 1 },
  responses: { when: (c) => c.cmd instanceof DeleteObjectCommand, after: 1 },
  'audit-pseudonymize': { when: (c) => c.cmd instanceof UpdateCommand && c.cmd.input.TableName === 'authz', after: 1 },
  'email-contact': { when: (c) => c.store === 'ses' },
  profile: { when: (c) => c.cmd instanceof DeleteCommand && c.cmd.input.TableName === 'profile' },
  'researcher-applications': { when: (c) => c.cmd instanceof DeleteCommand && c.cmd.input.TableName === 'applications', after: 2 },
  equipment: { when: (c) => c.cmd instanceof DeleteCommand && c.cmd.input.TableName === 'equipment', after: 2 },
  requests: { when: (c) => c.cmd instanceof DeleteCommand && c.cmd.input.TableName === 'requests' && String((c.cmd.input.Key as Item).pk) === 'REQ#r1', after: 1 },
  commitments: { when: (c) => c.cmd instanceof DeleteCommand && c.cmd.input.TableName === 'requests' && (c.cmd.input.Key as Item).sk === `COMMIT#${SUB}` },
  'cognito-user': { when: (c) => c.cmd instanceof AdminDeleteUserCommand },
  sessions: { when: (c) => c.cmd instanceof DeleteCommand && String((c.cmd.input.Key as Item).pk).startsWith('SESSION#'), after: 1 },
};

test('every eraser has a fault test', () => {
  assert.deepEqual(Object.keys(FAULTS).sort(), ERASERS.map((e) => e.name).sort());
});

for (const [name, fault] of Object.entries(FAULTS)) {
  test(`a retry after a failure in ${name} completes the erasure`, async () => {
    const w = new World();
    const before = structuredClone(w.auditEntries());
    w.failOn = fault.when;
    w.failAfter = fault.after ?? 0;
    const deps = w.deps();
    await assert.rejects(eraseUser(USER, deps), { name: 'ServiceUnavailable' });
    assert.equal(w.failOn, undefined, 'the fault fired');

    await eraseUser(USER, deps);
    await assertErased(w, before)();
    await assertOtherUserUntouched(w);
    // Still one pseudonym, even when the first attempt had rewritten some entries.
    assert.deepEqual([...pseudonymsIn(w)], ['deleted-user-test-1']);
  });
}

test('a retry after the user is already gone everywhere succeeds and changes nothing', async () => {
  const w = new World();
  await eraseUser(USER, w.deps());
  const snapshot = w.dump();
  await eraseUser(USER, w.deps());
  assert.equal(w.dump(), snapshot);
});

test('a user with no email (no profile) is still erased everywhere else', async () => {
  const w = new World();
  await eraseUser({ ...USER, email: undefined }, w.deps());
  assert.ok(!w.calls.some((c) => c.store === 'ses'));
  assert.ok(!w.dump().replaceAll(EMAIL, '').includes(SUB));
});

test('an entry rewritten concurrently by another erasure is read again, and both pseudonyms stick', async () => {
  const w = new World();
  const target = { pk: 'AUDIT#2026-11', sk: '2026-11-02T10:00:00.000Z#2' };
  let raced = false;
  w.beforeUpdate = (input) => {
    const key = input.Key as Item;
    if (!raced && key.pk === target.pk && key.sk === target.sk) {
      raced = true;
      // The actor's own erasure lands between our read and our write.
      const entry = w.find('authz', target)!;
      Object.assign(entry, replaceSub(entry, OTHER, 'deleted-user-other') as Item);
    }
  };
  await eraseUser(USER, w.deps());
  assert.ok(raced);
  const entry = w.find('authz', target)!;
  assert.equal(entry.actorSub, 'deleted-user-other');
  assert.equal(entry.targetSub, 'deleted-user-test-1');
  assert.equal(entry.target, 'USER#deleted-user-test-1');
});

test('eraseUser refuses a subject without a sub or username', async () => {
  const w = new World();
  await assert.rejects(eraseUser({ ...USER, sub: '' }, w.deps()));
  await assert.rejects(eraseUser({ ...USER, username: '' }, w.deps()));
  assert.equal(w.calls.length, 0);
});

// ------------------------------------------------ metadata and reviewer decisions (T-045)

test('createdBy, grantedBy, updatedBy, reviewerSub and authorSub are rewritten to the pseudonym, and nothing else changes', async () => {
  const w = new World();
  await eraseUser(USER, w.deps());
  const p = 'deleted-user-test-1';
  for (const item of METADATA) assert.deepEqual(w.find('authz', item), expected(item, p), `${item.pk} ${item.sk}`);
  for (const item of DECISIONS) assert.deepEqual(w.find('applications', item), expected(item, p), `${item.pk} ${item.sk}`);
  // Spot checks of each attribute.
  assert.equal(w.find('authz', { pk: 'PERM#x', sk: 'META' })?.createdBy, p);
  assert.equal(w.find('authz', { pk: 'PERM#x', sk: 'META' })?.updatedBy, OTHER);
  assert.equal(w.find('authz', { pk: 'PERM#y', sk: 'META' })?.updatedBy, p);
  assert.equal(w.find('authz', { pk: 'ROLE#r', sk: 'PERM#x' })?.grantedBy, p);
  assert.equal(w.find('authz', { pk: `USER#${OTHER}`, sk: 'PERM#x' })?.grantedBy, p);
  assert.equal(w.find('authz', { pk: 'FLAG#beta', sk: 'META' })?.updatedBy, p);
  assert.equal(w.find('applications', DECISIONS[1])?.reviewerSub, p);
  // No item was created (retired permission, erased applicant).
  assert.equal(w.find('authz', { pk: 'PERM#gone', sk: 'META' }), undefined);
  assert.equal(w.tables.applications.filter((i) => i.id === 'app-gone').length, 0);
  // The same pseudonym as the audit entries.
  assert.equal(w.auditEntries().find((e) => String(e.sk).endsWith('#13'))?.actorSub, p);
  // Inbox replies the erased user wrote as an admin keep their text; only the author changes.
  for (const item of INBOX.filter((i) => i.pk === 'MSG#C-BBBBB1')) assert.deepEqual(w.find('inbox', item), expected(item, p), `${item.pk} ${item.sk}`);
  assert.equal(w.find('inbox', { pk: 'MSG#C-BBBBB1', sk: 'REPLY#2026-12-07T10:00:00.000Z#r2' })?.authorSub, p);
  // A reply to a message that is gone creates nothing.
  assert.equal(w.tables.inbox.filter((i) => i.pk === 'MSG#C-GGGGG1').length, 0);
});

test('a user who never acted as an admin or reviewer has nothing rewritten by these erasers', async () => {
  const w = new World();
  w.tables.authz = w.tables.authz.filter((i) => i.actorSub !== SUB);
  await eraseUser(USER, w.deps());
  // (The responses eraser's own rewrite of the user's submitted response is not one of these.)
  assert.ok(!w.calls.some((c) => c.cmd instanceof ExecuteStatementCommand && !String(c.cmd.input.Statement).startsWith('UPDATE "responses"')));
  for (const item of METADATA.filter((i) => !String(i.pk).startsWith(`USER#${SUB}`))) assert.deepEqual(w.find('authz', item), item);
});

test('a rewrite whose condition fails (changed or deleted meanwhile) is skipped, and creates nothing', async () => {
  const w = new World();
  let n = 0;
  w.beforeStatement = (input) => {
    const [, pk, sk] = input.Parameters as string[];
    n++;
    // Another admin regrants ROLE#r PERM#x; FLAG#beta is deleted; a reviewer decision is deleted with its applicant.
    if (pk === 'ROLE#r' && sk === 'PERM#x') w.find('authz', { pk, sk })!.grantedBy = OTHER;
    if (pk === 'FLAG#beta') w.tables.authz = w.tables.authz.filter((i) => i.pk !== pk);
    if (pk === `USER#${THIRD}` && sk === DECISIONS[1].sk) w.tables.applications = w.tables.applications.filter((i) => i.sk !== sk);
  };
  await eraseUser(USER, w.deps());
  assert.ok(n > 0);
  assert.equal(w.find('authz', { pk: 'ROLE#r', sk: 'PERM#x' })?.grantedBy, OTHER);
  assert.equal(w.find('authz', { pk: 'FLAG#beta', sk: 'META' }), undefined, 'not re-created');
  assert.equal(w.find('applications', DECISIONS[1]), undefined, 'not re-created');
  assert.ok(!w.dump().includes(SUB));
});

test('an audit key from the index whose entry is gone, or whose actor changed, is skipped', async () => {
  const w = new World();
  const db = w.deps().db;
  // The index still lists an entry that the table no longer holds as SUB's.
  const realQuery = w.query.bind(w);
  w.query = (table: string, input: Item) => {
    const out = realQuery(table, input);
    if (input.IndexName === 'audit-by-actor' && (input.ExpressionAttributeValues as Item)[':sub'] === SUB && !input.ExclusiveStartKey) {
      out.Items = [{ pk: 'AUDIT#2026-01', sk: 'missing#0', actorSub: SUB }, ...out.Items];
    }
    return out;
  };
  await eraseUser(USER, { ...w.deps(), db });
  assert.ok(!w.dump().includes(SUB));
});

test('other users\' metadata and decisions are untouched when someone else is erased', async () => {
  const w = new World();
  await eraseUser({ sub: THIRD, username: 'third', email: undefined }, w.deps());
  // THIRD's application and decisions are deleted; the rest is as seeded.
  for (const item of METADATA) assert.deepEqual(w.find('authz', item), item);
  assert.equal(w.tables.applications.filter((i) => i.pk === `USER#${THIRD}`).length, 0);
});

// ------------------------------------------------ responses (T-072)

test('responses: unsubmitted ones go with their files, uploads and comments; submitted ones stay, pseudonymized', async () => {
  const w = new World();
  await eraseUser(USER, w.deps());
  const p = 'deleted-user-test-1';
  // Submitted: kept for the licensees, its file too; who submitted it is the pseudonym, the name replaced.
  assert.deepEqual(w.find('responses', { pk: 'REQ#r2', sk: 'RESP#s1' }), { ...RESPONSES[0], observerSub: p, observerName: ERASED_OBSERVER_NAME });
  assert.deepEqual(w.find('responses', { pk: 'REQ#r2', sk: 'FILE#s1#f1' }), RESPONSES[1]);
  assert.ok(w.objects.has('responses/r2/s1/science/M 57/f1-m57.fits'));
  // Unsubmitted: nothing was licensed, so nothing stays; the multipart upload was aborted.
  assert.equal(w.tables.responses.filter((i) => String(i.sk).includes('#s2')).length, 0);
  assert.ok(!w.objects.has('responses/r2/s2/dark/_/f2-dark.fits'));
  assert.equal(w.multipart.size, 0);
  // The quota item goes; nothing names the user, by sub or by name.
  assert.equal(w.find('responses', { pk: `OBS#${SUB}`, sk: 'QUOTA' }), undefined);
  // Their comment on the kept response stays, in full, under the same pseudonym; the other party's is untouched.
  assert.deepEqual(w.find('responses', { pk: 'REQ#r2', sk: 'CMT#s1#0000000000001#c2' }), { pk: 'REQ#r2', sk: 'CMT#s1#0000000000001#c2', id: 'c2', authorSub: p, role: 'observer', text: 'my reply' });
  assert.deepEqual(w.find('responses', { pk: 'REQ#r2', sk: 'CMT#s1#0000000000002#c3' }), { pk: 'REQ#r2', sk: 'CMT#s1#0000000000002#c3', id: 'c3', authorSub: OTHER, role: 'researcher', text: 'their question' });
  assert.ok(!w.dump().includes('Ada Erased'));
  // Only deletes and aborts reached S3, and only under responses/.
  assert.ok(w.calls.filter((c) => c.store === 's3').every((c) => c.cmd instanceof DeleteObjectCommand || c.cmd instanceof AbortMultipartUploadCommand));
});

test('responses: a researcher\'s requests take their responses with them, before the requests themselves go', async () => {
  const w = new World();
  await eraseUser(USER, w.deps());
  const i = (pred: (c: Call) => boolean) => w.calls.findIndex(pred);
  const response = i((c) => c.cmd instanceof DeleteCommand && (c.cmd.input as Item).TableName === 'responses' && ((c.cmd.input as Item).Key as Item).sk === 'RESP#o1');
  const request = i((c) => c.cmd instanceof DeleteCommand && (c.cmd.input as Item).TableName === 'requests' && ((c.cmd.input as Item).Key as Item).pk === 'REQ#r1');
  assert.ok(response >= 0 && request > response);
  // The response item goes after its file, so a retry still finds it.
  const file = i((c) => c.cmd instanceof DeleteCommand && ((c.cmd.input as Item).Key as Item).sk === 'FILE#o1#f3');
  assert.ok(file >= 0 && file < response);
  assert.ok(!w.objects.has('responses/r1/o1/flat/R/f3-flat.fits'));
});

test('responses: archives (T-083) go with the researcher\'s responses; a submitted response the observer erases keeps its archive', async () => {
  const w = new World();
  for (const name of ['archive.tar', 'analysis.csv', 'analysis.json', 'LICENSE.txt', 'manifest.json']) {
    w.objects.add(`responses/r1/o1/${name}`);
    w.objects.add(`responses/r2/s1/${name}`);
  }
  await eraseUser(USER, w.deps());
  assert.deepEqual([...w.objects].filter((k) => k.startsWith('responses/r1/o1/')), []);
  assert.equal([...w.objects].filter((k) => k.startsWith('responses/r2/s1/')).length, 6);
  // Deleted by key, as every other object: only deletes and aborts reached S3.
  assert.ok(w.calls.filter((c) => c.store === 's3').every((c) => c.cmd instanceof DeleteObjectCommand || c.cmd instanceof AbortMultipartUploadCommand));
});

test('responses: a failure after a file is deleted never releases the observer\'s quota twice', async () => {
  const w = new World();
  // Fail on the counter update of OTHER's quota, after the file item was deleted.
  w.failOn = (c) => c.cmd instanceof UpdateCommand && ((c.cmd.input as Item).Key as Item).pk === `OBS#${OTHER}`;
  await assert.rejects(eraseUser(USER, w.deps()), { name: 'ServiceUnavailable' });
  await eraseUser(USER, w.deps());
  // The release was lost with the failure (it fails safe: the quota shows more used, never less).
  assert.equal(w.find('responses', { pk: `OBS#${OTHER}`, sk: 'QUOTA' })?.usedBytes, 1000);
  assert.equal(w.tables.responses.filter((i) => i.pk === 'REQ#r1').length, 0);
});
