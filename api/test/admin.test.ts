import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import { DeleteCommand, GetCommand, QueryCommand, TransactWriteCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { AuthzStore, type DocClient } from '../src/lib/authz.ts';
import { adminRoutes, createHandler, type AdminDeps, type Sender } from '../src/handlers/admin.ts';

process.env.SITE_ORIGIN = 'https://example.test';

type Item = Record<string, unknown>;

function awsError(name: string): Error {
  const err = new Error(name);
  err.name = name;
  return err;
}

// ------------------------------------------------------------ fakes (no AWS)

// In-memory AuthzTable: Get, Query (base table and by-perm, paginated),
// Update, Delete and TransactWrite with the conditions admin.ts and authz.ts
// use. A failed condition cancels the whole transaction, as DynamoDB does.
class FakeTable {
  items: Item[] = [];
  transactions: Item[][] = [];
  pageSize = 2;

  get client(): DocClient {
    return { send: (cmd: unknown) => this.send(cmd) } as unknown as DocClient;
  }

  find(pk: unknown, sk: unknown) {
    return this.items.find((i) => i.pk === pk && i.sk === sk);
  }

  put(item: Item) {
    this.items = this.items.filter((i) => !(i.pk === item.pk && i.sk === item.sk));
    this.items.push(item);
  }

  get version() {
    return (this.find('CONFIG', 'VERSION')?.version as number | undefined) ?? 0;
  }

  audit() {
    return this.items.filter((i) => String(i.pk).startsWith('AUDIT#'));
  }

  async send(cmd: unknown): Promise<unknown> {
    const { input } = cmd as { input: Item };
    if (cmd instanceof GetCommand) {
      const key = input.Key as Item;
      return { Item: this.find(key.pk, key.sk) };
    }
    if (cmd instanceof QueryCommand) return this.query(input);
    if (cmd instanceof TransactWriteCommand) return this.transact(input.TransactItems as Item[]);
    if (cmd instanceof UpdateCommand || cmd instanceof DeleteCommand) {
      const key = input.Key as Item;
      if (!this.holds(this.find(key.pk, key.sk), input.ConditionExpression, input)) throw awsError('ConditionalCheckFailedException');
      if (cmd instanceof UpdateCommand) this.update(input);
      else this.items = this.items.filter((i) => !(i.pk === key.pk && i.sk === key.sk));
      return {};
    }
    throw new Error(`unexpected command ${(cmd as object).constructor.name}`);
  }

  /**
   * Evaluates a condition: atoms attribute_exists(a), attribute_not_exists(a),
   * a = :v and a < :v, joined by AND and OR, with at most one level of
   * parentheses. Sets compare by their members.
   */
  holds(item: Item | undefined, condition: unknown, body: Item): boolean {
    if (!condition) return true;
    const names = (body.ExpressionAttributeNames ?? {}) as Record<string, string>;
    const values = (body.ExpressionAttributeValues ?? {}) as Record<string, unknown>;
    const attr = (n: string) => item?.[names[n] ?? n];
    const norm = (v: unknown) => (v instanceof Set ? JSON.stringify([...v].sort()) : v);
    const atom = (text: string): boolean => {
      const t = text.trim();
      if (t === 'TRUE' || t === 'FALSE') return t === 'TRUE';
      let m = /^attribute_(not_)?exists\((\S+)\)$/.exec(t);
      if (m) return (attr(m[2]) !== undefined) !== !!m[1];
      m = /^(\S+) (=|<) (:\w+)$/.exec(t);
      assert.ok(m, `unexpected condition ${t}`);
      const [a, b] = [attr(m[1]), values[m[3]]];
      if (a === undefined) return false;
      return m[2] === '=' ? norm(a) === norm(b) : (a as string | number) < (b as string | number);
    };
    const or = (text: string): boolean => text.split(' OR ').some((part) => part.split(' AND ').every(atom));
    // Functions first, then one level of parentheses.
    const flat = String(condition)
      .replace(/attribute_(?:not_)?exists\(\S+?\)/g, (f) => (atom(f) ? 'TRUE' : 'FALSE'))
      .replace(/\(([^()]*)\)/g, (_, inner: string) => (or(inner) ? 'TRUE' : 'FALSE'));
    return or(flat);
  }

  query(input: Item) {
    const values = input.ExpressionAttributeValues as Record<string, string>;
    const expr = String(input.KeyConditionExpression);
    let matches: Item[];
    let order: (i: Item) => string;
    if (input.IndexName === 'by-perm') {
      const m = /^sk = (:\w+)(?: AND begins_with\(pk, (:\w+)\))?$/.exec(expr);
      assert.ok(m, `unexpected by-perm condition ${expr}`);
      matches = this.items.filter((i) => i.sk === values[m[1]] && (!m[2] || String(i.pk).startsWith(values[m[2]])));
      order = (i) => String(i.pk);
    } else {
      assert.equal(input.IndexName, undefined);
      const m = /^pk = (:\w+)(?: AND begins_with\(sk, (:\w+)\))?$/.exec(expr);
      assert.ok(m, `unexpected condition ${expr}`);
      matches = this.items.filter((i) => i.pk === values[m[1]] && (!m[2] || String(i.sk).startsWith(values[m[2]])));
      order = (i) => String(i.sk);
    }
    matches.sort((a, b) => order(a).localeCompare(order(b)));
    if (input.ScanIndexForward === false) matches.reverse();
    const startKey = input.ExclusiveStartKey as Item | undefined;
    const start = startKey ? matches.findIndex((i) => i.pk === startKey.pk && i.sk === startKey.sk) + 1 : 0;
    const size = Math.min(this.pageSize, (input.Limit as number | undefined) ?? Infinity);
    const page = matches.slice(start, start + size);
    const last = page.at(-1);
    const more = start + size < matches.length;
    return { Items: page, LastEvaluatedKey: more && last ? { pk: last.pk, sk: last.sk } : undefined };
  }

  transact(ops: Item[]) {
    assert.ok(ops.length <= 100);
    const keys = ops.map((op) => {
      const [kind, body] = Object.entries(op)[0] as [string, Item];
      const key = (kind === 'Put' ? body.Item : body.Key) as Item;
      return `${key.pk}|${key.sk}`;
    });
    assert.equal(new Set(keys).size, keys.length, 'one operation per item in a transaction');
    const check = (key: Item, condition: unknown, body: Item) => {
      if (!this.holds(this.find(key.pk, key.sk), condition, body)) throw awsError('TransactionCanceledException');
    };
    for (const op of ops) {
      const [kind, body] = Object.entries(op)[0] as [string, Item];
      check(kind === 'Put' ? (body.Item as Item) : (body.Key as Item), body.ConditionExpression, body);
    }
    for (const op of ops) {
      const [kind, body] = Object.entries(op)[0] as [string, Item];
      if (kind === 'Put') this.put({ ...(body.Item as Item) });
      else if (kind === 'Delete') {
        const key = body.Key as Item;
        this.items = this.items.filter((i) => !(i.pk === key.pk && i.sk === key.sk));
      } else if (kind === 'Update') this.update(body);
    }
    this.transactions.push(ops);
    return {};
  }

  update(body: Item) {
    const key = body.Key as Item;
    const item = this.find(key.pk, key.sk) ?? { ...key };
    const names = (body.ExpressionAttributeNames ?? {}) as Record<string, string>;
    const values = (body.ExpressionAttributeValues ?? {}) as Record<string, unknown>;
    const expr = String(body.UpdateExpression);
    const attr = (n: string) => names[n] ?? n;
    if (expr.startsWith('ADD ')) {
      const [, n, v] = /^ADD (\S+) (:\w+)$/.exec(expr)!;
      item[attr(n)] = ((item[attr(n)] as number | undefined) ?? 0) + (values[v] as number);
    } else {
      for (const part of expr.slice('SET '.length).split(',')) {
        const [n, v] = part.split('=').map((s) => s.trim());
        item[attr(n)] = values[v];
      }
    }
    this.put(item);
  }
}

interface FakeUser {
  sub: string;
  email: string;
  name?: string;
  status?: string;
  mfa?: string[];
  signedOut?: boolean;
}

class FakeCognito implements Sender {
  /** Members are Cognito usernames. */
  groups = new Map<string, { description: string; members: string[] }>();
  /** Username -> user. */
  users = new Map<string, FakeUser>();
  memberPageSize = 60;
  calls: string[] = [];
  inputs: Item[] = [];
  fail: Record<string, string> = {};
  /** Fails a command only for this group (partial failures). */
  failGroup: { command: string; group: string; error: string } | undefined;

  attributes(username: string) {
    const u = this.users.get(username);
    const attrs = [{ Name: 'sub', Value: u?.sub ?? username }];
    if (u) attrs.push({ Name: 'email', Value: u.email });
    if (u?.name) attrs.push({ Name: 'name', Value: u.name });
    return attrs;
  }

  cognitoUser(username: string) {
    const u = this.users.get(username)!;
    return { Username: username, UserStatus: u.status ?? 'CONFIRMED', Enabled: true, Attributes: this.attributes(username) };
  }

  groupsOf(username: string) {
    return [...this.groups].filter(([, g]) => g.members.includes(username)).map(([n]) => n).sort();
  }

  async send(cmd: unknown): Promise<unknown> {
    const name = (cmd as object).constructor.name;
    const input = (cmd as { input: Item }).input;
    this.calls.push(name);
    this.inputs.push(input);
    if (this.fail[name]) throw awsError(this.fail[name]);
    const groupName = input.GroupName as string;
    const group = this.groups.get(groupName);
    if (this.failGroup && this.failGroup.command === name && this.failGroup.group === groupName) throw awsError(this.failGroup.error);
    const username = input.Username as string;
    const user = this.users.get(username);
    switch (name) {
      case 'ListUsersCommand': {
        const m = /^(email|sub) (\^=|=) "([^"]*)"$/.exec(String(input.Filter));
        assert.ok(m, `unexpected filter ${input.Filter}`);
        const [, attr, op, value] = m;
        const found = [...this.users]
          .filter(([, u]) => {
            const v = attr === 'email' ? u.email : u.sub;
            return op === '=' ? v === value : v.startsWith(value);
          })
          .map(([n]) => this.cognitoUser(n));
        return { Users: found.slice(0, (input.Limit as number) ?? 60) };
      }
      case 'AdminGetUserCommand':
        if (!user) throw awsError('UserNotFoundException');
        return { Username: username, UserMFASettingList: user.mfa, PreferredMfaSetting: user.mfa?.[0] };
      case 'AdminListGroupsForUserCommand': {
        if (!user) throw awsError('UserNotFoundException');
        // One group per page, so the NextToken loop is exercised.
        const all = this.groupsOf(username);
        const i = input.NextToken ? Number(input.NextToken) : 0;
        return { Groups: all.slice(i, i + 1).map((g) => ({ GroupName: g })), NextToken: i + 1 < all.length ? String(i + 1) : undefined };
      }
      case 'AdminAddUserToGroupCommand':
        if (!user) throw awsError('UserNotFoundException');
        if (!group) throw awsError('ResourceNotFoundException');
        if (!group.members.includes(username)) group.members.push(username);
        return {};
      case 'AdminRemoveUserFromGroupCommand':
        if (!user) throw awsError('UserNotFoundException');
        if (!group) throw awsError('ResourceNotFoundException');
        group.members = group.members.filter((m) => m !== username);
        return {};
      case 'AdminUserGlobalSignOutCommand':
        if (!user) throw awsError('UserNotFoundException');
        user.signedOut = true;
        return {};
      case 'ListGroupsCommand': {
        // One group per page, so the NextToken loop is exercised.
        const all = [...this.groups.keys()].sort();
        const i = input.NextToken ? Number(input.NextToken) : 0;
        const g = all[i];
        return {
          Groups: g ? [{ GroupName: g, Description: this.groups.get(g)!.description }] : [],
          NextToken: i + 1 < all.length ? String(i + 1) : undefined,
        };
      }
      case 'GetGroupCommand':
        if (!group) throw awsError('ResourceNotFoundException');
        return { Group: { GroupName: groupName, Description: group.description } };
      case 'CreateGroupCommand':
        if (group) throw awsError('GroupExistsException');
        this.groups.set(groupName, { description: input.Description as string, members: [] });
        return {};
      case 'UpdateGroupCommand':
        if (!group) throw awsError('ResourceNotFoundException');
        group.description = input.Description as string;
        return {};
      case 'DeleteGroupCommand':
        if (!group) throw awsError('ResourceNotFoundException');
        this.groups.delete(groupName);
        return {};
      case 'ListUsersInGroupCommand':
        if (!group) throw awsError('ResourceNotFoundException');
        {
          // Pages of at most `pageSize` members, so the NextToken loop is exercised.
          const size = Math.min((input.Limit as number) ?? 60, this.memberPageSize);
          const i = input.NextToken ? Number(input.NextToken) : 0;
          return {
            Users: group.members.slice(i, i + size).map((u) => this.cognitoUser(u)),
            NextToken: i + size < group.members.length ? String(i + size) : undefined,
          };
        }
      default:
        throw new Error(`unexpected Cognito command ${name}`);
    }
  }
}

class FakeApiGateway implements Sender {
  routes: { RouteKey: string; AuthorizationType: string; AuthorizerId?: string }[] = [];
  apiIds: unknown[] = [];

  async send(cmd: unknown): Promise<unknown> {
    const name = (cmd as object).constructor.name;
    assert.equal(name, 'GetRoutesCommand');
    const input = (cmd as { input: Item }).input;
    this.apiIds.push(input.ApiId);
    // Two routes per page.
    const i = input.NextToken ? Number(input.NextToken) : 0;
    return { Items: this.routes.slice(i, i + 2), NextToken: i + 2 < this.routes.length ? String(i + 2) : undefined };
  }
}

const jwe = (RouteKey: string) => ({ RouteKey, AuthorizationType: 'CUSTOM', AuthorizerId: 'auth1' });
const open = (RouteKey: string) => ({ RouteKey, AuthorizationType: 'NONE' });

// ------------------------------------------------------------ fixture

const NOW = Date.parse('2026-12-09T12:00:00.000Z');
const ADMIN_SUB = 'admin-sub-1';

let table: FakeTable;
let cognito: FakeCognito;
let apigw: FakeApiGateway;
let handler: ReturnType<typeof createHandler>;
let sessionsDeleted: string[];
let env: Record<string, string | undefined>;
let waits: number[];
let errors: unknown[][];

const realLog = console.log;
const realError = console.error;

beforeEach(() => {
  console.log = () => {};
  errors = [];
  console.error = (...args: unknown[]) => void errors.push(args);
  waits = [];
  table = new FakeTable();
  cognito = new FakeCognito();
  apigw = new FakeApiGateway();
  sessionsDeleted = [];
  env = { RESEARCHER_NOTICE_VERSION: '2026-12-draft' };
  let clock = NOW;
  const deps: AdminDeps = {
    db: table.client,
    table: 'authz',
    store: new AuthzStore({ db: table.client, table: 'authz', clock: () => clock++ }),
    cognito,
    userPoolId: 'pool',
    apigw,
    apiId: 'api1',
    deleteSessions: async (sub) => {
      sessionsDeleted.push(sub);
    },
    // Each call (here and in the store) moves a millisecond on, so audit entries are ordered.
    clock: () => clock++,
    env,
    wait: async (ms) => void waits.push(ms),
  };
  handler = createHandler(() => deps);

  // What authz-bootstrap leaves behind, plus a little more.
  table.put({ pk: 'CONFIG', sk: 'VERSION', version: 5 });
  // `uses` as the back-fill leaves it: grants and route requirements of each.
  table.put({ pk: 'PERM#admin', sk: 'META', description: 'Admin API', createdAt: '2026-12-01T00:00:00.000Z', uses: 3 });
  table.put({ pk: 'PERM#observations:submit', sk: 'META', description: 'Submit observations', createdAt: '2026-12-02T00:00:00.000Z', uses: 3 });
  table.put({ pk: 'PERM#telescopes:manage', sk: 'META', description: 'Manage telescopes', createdAt: '2026-12-03T00:00:00.000Z', uses: 0 });
  table.put({ pk: 'ROLE#admin', sk: 'PERM#admin' });
  table.put({ pk: 'ROLE#observers', sk: 'PERM#observations:submit' });
  table.put({ pk: 'USER#u2', sk: 'PERM#observations:submit' });
  table.put({ pk: 'ROUTE#GET /api/profile', sk: 'META', permissions: new Set(['authenticated']) });
  table.put({ pk: 'ROUTE#GET /api/admin/roles', sk: 'META', permissions: new Set(['admin']) });
  table.put({ pk: 'ROUTE#POST /api/observations', sk: 'META', permissions: new Set(['observations:submit']) });
  table.put({ pk: 'ROUTE#GET /api/admin/old', sk: 'META', permissions: new Set(['admin']) });
  cognito.groups.set('admin', { description: 'Administrators', members: ['root'] });
  cognito.groups.set('observers', { description: 'Observers', members: ['u3-name'] });
  // Usernames differ from subs, as for social sign-in: the API maps one to the other.
  cognito.users.set('root', { sub: ADMIN_SUB, email: 'root@example.test', name: 'Root', mfa: ['SOFTWARE_TOKEN_MFA'] });
  cognito.users.set('u2-name', { sub: 'u2', email: 'ada@example.test', name: 'Ada' });
  cognito.users.set('u3-name', { sub: 'u3', email: 'adam@example.test' });
  cognito.users.set('google_u4', { sub: 'u4', email: 'bea@example.test', status: 'EXTERNAL_PROVIDER' });
  cognito.groups.set('empty', { description: 'Nobody yet', members: [] });
  apigw.routes = [
    jwe('GET /api/profile'),
    jwe('GET /api/admin/roles'),
    jwe('POST /api/observations'),
    jwe('GET /api/telescopes'),
    open('POST /api/auth/login'),
  ];
});

afterEach(() => {
  console.log = realLog;
  console.error = realError;
});

interface Call {
  path?: Record<string, string>;
  query?: Record<string, string>;
  body?: unknown;
  permissions?: string;
}

async function call(routeKey: string, opts: Call = {}) {
  const event = {
    routeKey,
    headers: {},
    pathParameters: opts.path,
    queryStringParameters: opts.query,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    isBase64Encoded: false,
    requestContext: {
      authorizer: { lambda: { sub: ADMIN_SUB, username: 'root', permissions: opts.permissions ?? 'admin authenticated' } },
    },
  } as unknown as APIGatewayProxyEventV2;
  const r = await handler(event);
  return { status: r.statusCode, body: JSON.parse(r.body ?? '{}') };
}

/** The one audited write a change made: its audit entry, after a single version bump. */
function lastAudit(versionBefore = 5) {
  assert.equal(table.version, versionBefore + 1, 'CONFIG/VERSION is incremented once');
  const tx = table.transactions.at(-1)!;
  const auditPut = tx.find((op) => String(((op.Put as Item | undefined)?.Item as Item | undefined)?.pk ?? '').startsWith('AUDIT#'));
  assert.ok(auditPut, 'the audit entry is in the same transaction');
  assert.ok(tx.some((op) => ((op.Update as Item | undefined)?.Key as Item | undefined)?.pk === 'CONFIG'), 'the version bump is in the same transaction');
  const entry = (auditPut.Put as Item).Item as Item;
  assert.equal(entry.actorSub, ADMIN_SUB);
  assert.equal(entry.pk, 'AUDIT#2026-12');
  return entry;
}

/** A permission's use count (PERM#<name>/META `uses`). */
function uses(name: string) {
  return table.find(`PERM#${name}`, 'META')?.uses as number | undefined;
}

/** Puts a grant as a committed change leaves it: the item and its counted use. */
function putGrant(pk: string, perm: string) {
  table.put({ pk, sk: `PERM#${perm}` });
  const meta = table.find(`PERM#${perm}`, 'META')!;
  meta.uses = ((meta.uses as number | undefined) ?? 0) + 1;
}

function assertNoChange() {
  assert.equal(table.transactions.length, 0, 'nothing written');
  assert.equal(table.version, 5);
}

// ------------------------------------------------------------ admin floor

const allRoutes = Object.keys(adminRoutes(() => { throw new Error('not called'); }));

test('every admin route requires admin in code, even if the authorizer let the request through', async () => {
  assert.equal(allRoutes.length, 23);
  for (const key of allRoutes) {
    const r = await call(key, {
      permissions: 'authenticated observations:submit',
      path: { name: 'x', role: 'x', routeKey: 'x', sub: 'u2' },
      query: { q: 'a' },
      body: {},
    });
    assert.equal(r.status, 403, key);
    assert.equal(r.body.error, 'forbidden');
  }
  assertNoChange();
});

test('every admin route declares auth admin', () => {
  for (const [key, route] of Object.entries(adminRoutes(() => { throw new Error('not called'); }))) {
    assert.equal(route.auth, 'admin', key);
  }
});

// ------------------------------------------------------------ permissions

test('GET permissions lists each with usage counts, plus the implicit authenticated', async () => {
  const r = await call('GET /api/admin/permissions');
  assert.equal(r.status, 200);
  const byName = Object.fromEntries(r.body.permissions.map((p: { name: string }) => [p.name, p]));
  assert.deepEqual(Object.keys(byName), ['admin', 'authenticated', 'observations:submit', 'telescopes:manage']);
  assert.deepEqual(byName['observations:submit'], {
    name: 'observations:submit',
    description: 'Submit observations',
    createdAt: '2026-12-02T00:00:00.000Z',
    reserved: false,
    usage: { roles: 1, users: 1, routes: 1, everyone: false, exclusions: 0 },
  });
  assert.deepEqual(byName.admin.usage, { roles: 1, users: 0, routes: 2, everyone: false, exclusions: 0 });
  assert.equal(byName.admin.reserved, true);
  assert.deepEqual(byName.authenticated.usage, { roles: 0, users: 0, routes: 1, everyone: false, exclusions: 0 });
  assert.equal(byName.authenticated.reserved, true);
  assert.deepEqual(byName['telescopes:manage'].usage, { roles: 0, users: 0, routes: 0, everyone: false, exclusions: 0 });
});

test('POST permissions creates one, with an audit entry and a version bump', async () => {
  const r = await call('POST /api/admin/permissions', { body: { name: 'reports:read', description: '  Read reports ' } });
  assert.equal(r.status, 201);
  assert.deepEqual(r.body, { name: 'reports:read', description: 'Read reports' });
  const item = table.find('PERM#reports:read', 'META')!;
  assert.equal(item.description, 'Read reports');
  assert.equal(item.createdBy, ADMIN_SUB);
  const entry = lastAudit();
  assert.equal(entry.action, 'permission.create');
  assert.equal(entry.target, 'PERM#reports:read');
  assert.deepEqual(entry.after, { description: 'Read reports' });
});

test('POST permissions refuses invalid and reserved names, duplicates, and a missing description', async () => {
  for (const name of ['Bad', 'a:b:c', 'x'.repeat(65), '', 7, undefined]) {
    const r = await call('POST /api/admin/permissions', { body: { name, description: 'd' } });
    assert.equal(r.status, 400, String(name));
    assert.equal(r.body.error, 'invalid_permission');
  }
  for (const name of ['admin', 'authenticated']) {
    const r = await call('POST /api/admin/permissions', { body: { name, description: 'd' } });
    assert.equal(r.status, 400);
    assert.equal(r.body.error, 'reserved_permission');
  }
  const dup = await call('POST /api/admin/permissions', { body: { name: 'telescopes:manage', description: 'd' } });
  assert.equal(dup.status, 409);
  assert.equal(dup.body.error, 'exists');
  for (const description of [undefined, '', '   ', 'x'.repeat(501), 3]) {
    const r = await call('POST /api/admin/permissions', { body: { name: 'reports:read', description } });
    assert.equal(r.status, 400);
    assert.equal(r.body.error, 'invalid_description');
  }
  const notJson = await handler({
    routeKey: 'POST /api/admin/permissions',
    headers: {},
    body: '[1]',
    isBase64Encoded: false,
    requestContext: { authorizer: { lambda: { sub: ADMIN_SUB, permissions: 'admin' } } },
  } as unknown as APIGatewayProxyEventV2);
  assert.equal(notJson.statusCode, 400);
  assertNoChange();
});

test('PATCH permissions/{name} edits the description, with before and after in the audit', async () => {
  const r = await call('PATCH /api/admin/permissions/{name}', { path: { name: 'telescopes%3Amanage' }, body: { description: 'Add and edit telescopes' } });
  assert.equal(r.status, 200);
  assert.equal(table.find('PERM#telescopes:manage', 'META')!.description, 'Add and edit telescopes');
  assert.equal(table.find('PERM#telescopes:manage', 'META')!.updatedBy, ADMIN_SUB);
  const entry = lastAudit();
  assert.equal(entry.action, 'permission.describe');
  assert.deepEqual(entry.before, { description: 'Manage telescopes' });
  assert.deepEqual(entry.after, { description: 'Add and edit telescopes' });
});

test('PATCH permissions/{name}: unknown is 404, authenticated and invalid names are 400', async () => {
  assert.equal((await call('PATCH /api/admin/permissions/{name}', { path: { name: 'nope' }, body: { description: 'd' } })).status, 404);
  const auth = await call('PATCH /api/admin/permissions/{name}', { path: { name: 'authenticated' }, body: { description: 'd' } });
  assert.equal(auth.status, 400);
  assert.equal(auth.body.error, 'reserved_permission');
  assert.equal((await call('PATCH /api/admin/permissions/{name}', { path: { name: 'Bad Name' }, body: { description: 'd' } })).status, 400);
  assert.equal((await call('PATCH /api/admin/permissions/{name}', { path: { name: '%E0%A4%A' }, body: { description: 'd' } })).status, 400);
  assert.equal((await call('PATCH /api/admin/permissions/{name}', { path: { name: 'telescopes:manage' }, body: {} })).status, 400);
  assertNoChange();
});

test('DELETE permissions/{name} retires an unused permission, with an audit entry', async () => {
  const r = await call('DELETE /api/admin/permissions/{name}', { path: { name: 'telescopes:manage' } });
  assert.equal(r.status, 200);
  assert.equal(table.find('PERM#telescopes:manage', 'META'), undefined);
  const entry = lastAudit();
  assert.equal(entry.action, 'permission.retire');
  assert.equal(entry.target, 'PERM#telescopes:manage');
  assert.deepEqual(entry.before, { description: 'Manage telescopes' });
});

test('DELETE permissions/{name} is refused while in use, and lists the uses', async () => {
  const r = await call('DELETE /api/admin/permissions/{name}', { path: { name: 'observations:submit' } });
  assert.equal(r.status, 409);
  assert.equal(r.body.error, 'in_use');
  assert.deepEqual(r.body.uses, { roles: ['observers'], users: ['u2'], routes: ['POST /api/observations'], everyone: false, excludedBy: [] });
  assert.ok(table.find('PERM#observations:submit', 'META'));
  assertNoChange();
});

test('DELETE permissions/{name} refuses admin and authenticated, and 404s an unknown one', async () => {
  for (const name of ['admin', 'authenticated']) {
    const r = await call('DELETE /api/admin/permissions/{name}', { path: { name } });
    assert.equal(r.status, 400);
    assert.equal(r.body.error, 'reserved_permission');
  }
  assert.equal((await call('DELETE /api/admin/permissions/{name}', { path: { name: 'nope' } })).status, 404);
  assertNoChange();
});

// ------------------------------------------------------------ use counts (T-052)

/** Hides items from the by-perm index, as its eventual consistency may. */
function lagIndex(hidden: (i: Item) => boolean) {
  const real = table.query.bind(table);
  table.query = (input: Item) => {
    const out = real(input);
    return input.IndexName === 'by-perm' ? { ...out, Items: out.Items.filter((i) => !hidden(i)) } : out;
  };
}

test('DELETE permissions/{name}: a grant the index does not show yet still blocks retirement (409)', async () => {
  putGrant('ROLE#empty', 'telescopes:manage');
  lagIndex((i) => i.pk === 'ROLE#empty');
  const r = await call('DELETE /api/admin/permissions/{name}', { path: { name: 'telescopes:manage' } });
  assert.equal(r.status, 409);
  assert.equal(r.body.error, 'in_use');
  assert.equal(r.body.count, 1);
  assert.deepEqual(r.body.uses, { roles: [], users: [], routes: [], everyone: false, excludedBy: [] });
  assert.ok(table.find('PERM#telescopes:manage', 'META'));
  assertNoChange();
});

test('DELETE permissions/{name}: a grant committed after the check cancels the retirement (409 in_use)', async () => {
  const real = table.send.bind(table);
  table.send = async (cmd: unknown) => {
    // Another admin's grant commits just before the retirement's transaction.
    if (cmd instanceof TransactWriteCommand && table.find('ROLE#empty', 'PERM#telescopes:manage') === undefined) putGrant('ROLE#empty', 'telescopes:manage');
    return real(cmd);
  };
  const r = await call('DELETE /api/admin/permissions/{name}', { path: { name: 'telescopes:manage' } });
  assert.equal(r.status, 409);
  assert.equal(r.body.error, 'in_use');
  assert.deepEqual(r.body.uses.roles, ['empty']);
  assert.ok(table.find('PERM#telescopes:manage', 'META'));
  assertNoChange();
});

test('uses go up and down with role grants, direct grants and route requirements; retiring after the last works', async () => {
  assert.equal((await call('POST /api/admin/permissions', { body: { name: 'reports:read', description: 'Read reports' } })).status, 201);
  assert.equal(uses('reports:read'), 0);
  const role = (permissions: string[]) => call('PUT /api/admin/roles/{role}/permissions', { path: { role: 'empty' }, body: { permissions } });
  const user = (permissions: string[]) => call('PUT /api/admin/users/{sub}/permissions', { path: { sub: 'u3' }, body: { permissions } });
  const route = (permissions: string[]) => call('PUT /api/admin/routes/{routeKey}', { path: { routeKey: 'GET /api/telescopes' }, body: { permissions } });

  assert.equal((await role(['reports:read'])).status, 200);
  assert.equal(uses('reports:read'), 1);
  assert.equal((await user(['reports:read'])).status, 200);
  assert.equal(uses('reports:read'), 2);
  assert.equal((await route(['authenticated', 'reports:read'])).status, 200);
  assert.equal(uses('reports:read'), 3);
  // Swapping a route's permission moves both counts.
  assert.equal((await route(['authenticated', 'telescopes:manage'])).status, 200);
  assert.equal(uses('reports:read'), 2);
  assert.equal(uses('telescopes:manage'), 1);

  assert.equal((await call('DELETE /api/admin/permissions/{name}', { path: { name: 'reports:read' } })).status, 409);
  assert.equal((await role([])).status, 200);
  assert.equal(uses('reports:read'), 1);
  assert.equal((await user([])).status, 200);
  assert.equal(uses('reports:read'), 0);
  const retired = await call('DELETE /api/admin/permissions/{name}', { path: { name: 'reports:read' } });
  assert.equal(retired.status, 200);
  assert.equal(table.find('PERM#reports:read', 'META'), undefined);
  // Clearing the route moves telescopes:manage back down; authenticated is never counted.
  assert.equal((await route([])).status, 200);
  assert.equal(uses('telescopes:manage'), 0);
  assert.equal(table.find('PERM#authenticated', 'META'), undefined);
});

test('the same grant made twice at once is counted once (the second cancels)', async () => {
  const real = table.send.bind(table);
  table.send = async (cmd: unknown) => {
    // The other admin's identical change commits first.
    if (cmd instanceof TransactWriteCommand && !table.find('ROLE#empty', 'PERM#telescopes:manage')) putGrant('ROLE#empty', 'telescopes:manage');
    return real(cmd);
  };
  const r = await call('PUT /api/admin/roles/{role}/permissions', { path: { role: 'empty' }, body: { permissions: ['telescopes:manage'] } });
  assert.equal(r.status, 409);
  assert.equal(uses('telescopes:manage'), 1);
});

test('PUT routes/{routeKey}: a requirement changed meanwhile cancels the change, so counts stay right', async () => {
  const real = table.send.bind(table);
  table.send = async (cmd: unknown) => {
    if (cmd instanceof TransactWriteCommand) table.find('ROUTE#POST /api/observations', 'META')!.permissions = new Set(['admin']);
    return real(cmd);
  };
  const r = await call('PUT /api/admin/routes/{routeKey}', { path: { routeKey: 'POST /api/observations' }, body: { permissions: ['telescopes:manage'] } });
  assert.equal(r.status, 409);
  assert.equal(uses('observations:submit'), 3);
  assert.equal(uses('telescopes:manage'), 0);
});

test('removing a grant of a permission that no longer exists moves no count and creates nothing', async () => {
  table.put({ pk: 'ROLE#observers', sk: 'PERM#ghost' });
  const r = await call('PUT /api/admin/roles/{role}/permissions', { path: { role: 'observers' }, body: { permissions: ['observations:submit'] } });
  assert.equal(r.status, 200);
  assert.equal(table.find('ROLE#observers', 'PERM#ghost'), undefined);
  assert.equal(table.find('PERM#ghost', 'META'), undefined);
  assert.equal(uses('observations:submit'), 3);
});

test('a permission not yet back-filled (no uses) falls back to the index for retirement', async () => {
  delete table.find('PERM#telescopes:manage', 'META')!.uses;
  table.put({ pk: 'USER#u3', sk: 'PERM#telescopes:manage' });
  const used = await call('DELETE /api/admin/permissions/{name}', { path: { name: 'telescopes:manage' } });
  assert.equal(used.status, 409);
  assert.deepEqual(used.body.uses.users, ['u3']);
  table.items = table.items.filter((i) => !(i.pk === 'USER#u3'));
  assert.equal((await call('DELETE /api/admin/permissions/{name}', { path: { name: 'telescopes:manage' } })).status, 200);
});

// ------------------------------------------------------------ roles

test('GET roles lists Cognito groups (all pages) with their permissions', async () => {
  const r = await call('GET /api/admin/roles');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.roles, [
    { name: 'admin', description: 'Administrators', permissions: ['admin'], exclusions: [], protected: true, memberCount: 1 },
    { name: 'empty', description: 'Nobody yet', permissions: [], exclusions: [], protected: false, memberCount: 0 },
    { name: 'observers', description: 'Observers', permissions: ['observations:submit'], exclusions: [], protected: false, memberCount: 1 },
  ]);
  assert.deepEqual(r.body.everyone, { permissions: [] });
});

test('GET roles counts members across pages of ListUsersInGroup', async () => {
  cognito.groups.get('observers')!.members.push('u2-name', 'google_u4');
  cognito.memberPageSize = 2;
  const r = await call('GET /api/admin/roles');
  const counts = Object.fromEntries(r.body.roles.map((x: { name: string; memberCount: number }) => [x.name, x.memberCount]));
  assert.deepEqual(counts, { admin: 1, empty: 0, observers: 3 });
  assert.ok(cognito.calls.filter((c) => c === 'ListUsersInGroupCommand').length >= 4); // admin, empty, and two pages of observers
});

test('POST roles creates a Cognito group with a description, and audits it', async () => {
  const r = await call('POST /api/admin/roles', { body: { name: 'researchers', description: 'Research staff' } });
  assert.equal(r.status, 201);
  assert.deepEqual(cognito.groups.get('researchers'), { description: 'Research staff', members: [] });
  const entry = lastAudit();
  assert.equal(entry.action, 'role.create');
  assert.equal(entry.target, 'ROLE#researchers');
  assert.deepEqual(entry.after, { description: 'Research staff' });
});

test('POST roles refuses bad names, a missing description and an existing group', async () => {
  for (const name of ['', 'has space', '-lead', 'x'.repeat(129), 5]) {
    const r = await call('POST /api/admin/roles', { body: { name, description: 'd' } });
    assert.equal(r.status, 400, String(name));
    assert.equal(r.body.error, 'invalid_name');
  }
  assert.equal((await call('POST /api/admin/roles', { body: { name: 'ok' } })).status, 400);
  const dup = await call('POST /api/admin/roles', { body: { name: 'observers', description: 'd' } });
  assert.equal(dup.status, 409);
  assert.equal(dup.body.error, 'exists');
  // Only the duplicate reached Cognito; invalid input never did.
  assert.equal(cognito.calls.filter((c) => c === 'CreateGroupCommand').length, 1);
  assertNoChange();
});

test('PATCH roles/{role} edits the description, and audits before and after', async () => {
  const r = await call('PATCH /api/admin/roles/{role}', { path: { role: 'observers' }, body: { description: 'Amateur observers' } });
  assert.equal(r.status, 200);
  assert.equal(cognito.groups.get('observers')!.description, 'Amateur observers');
  const entry = lastAudit();
  assert.equal(entry.action, 'role.describe');
  assert.deepEqual(entry.before, { description: 'Observers' });
  assert.deepEqual(entry.after, { description: 'Amateur observers' });
});

test('PATCH roles/{role}: unknown is 404, bad name or description is 400', async () => {
  assert.equal((await call('PATCH /api/admin/roles/{role}', { path: { role: 'nope' }, body: { description: 'd' } })).status, 404);
  assert.equal((await call('PATCH /api/admin/roles/{role}', { path: { role: 'a b' }, body: { description: 'd' } })).status, 400);
  assert.equal((await call('PATCH /api/admin/roles/{role}', { path: { role: 'observers' }, body: { description: '' } })).status, 400);
  assert.equal(cognito.calls.includes('UpdateGroupCommand'), false);
  assertNoChange();
});

test('DELETE roles/{role} deletes an empty group and its grants, with an audit entry', async () => {
  putGrant('ROLE#empty', 'telescopes:manage');
  const r = await call('DELETE /api/admin/roles/{role}', { path: { role: 'empty' } });
  assert.equal(r.status, 200);
  assert.equal(cognito.groups.has('empty'), false);
  assert.equal(table.find('ROLE#empty', 'PERM#telescopes:manage'), undefined);
  const entry = lastAudit();
  assert.equal(entry.action, 'role.delete');
  assert.deepEqual(entry.before, { description: 'Nobody yet', permissions: ['telescopes:manage'] });
  assert.ok(cognito.calls.includes('DeleteGroupCommand'));
  // The grant's use is uncounted in the same transaction, and the marker is gone.
  assert.equal(uses('telescopes:manage'), 0);
  assert.equal(table.find('ROLE#empty', 'META'), undefined);
});

test('DELETE roles/{role} is refused while the group has members', async () => {
  const r = await call('DELETE /api/admin/roles/{role}', { path: { role: 'observers' } });
  assert.equal(r.status, 409);
  assert.equal(r.body.error, 'has_members');
  assert.ok(cognito.groups.has('observers'));
  assert.ok(table.find('ROLE#observers', 'PERM#observations:submit'));
  assertNoChange();
});

test('DELETE roles/admin is always refused, even with no members', async () => {
  cognito.groups.get('admin')!.members = [];
  const r = await call('DELETE /api/admin/roles/{role}', { path: { role: 'admin' } });
  assert.equal(r.status, 409);
  assert.equal(r.body.error, 'protected');
  assert.ok(cognito.groups.has('admin'));
  assert.equal(cognito.calls.includes('DeleteGroupCommand'), false);
  assertNoChange();
});

test('DELETE roles/{role} 404s an unknown role', async () => {
  assert.equal((await call('DELETE /api/admin/roles/{role}', { path: { role: 'nope' } })).status, 404);
  assertNoChange();
});

test('DELETE roles/{role}: if Cognito then fails, the role is left without grants (fail closed)', async () => {
  putGrant('ROLE#empty', 'telescopes:manage');
  cognito.fail.DeleteGroupCommand = 'TooManyRequestsException';
  const r = await call('DELETE /api/admin/roles/{role}', { path: { role: 'empty' } });
  assert.equal(r.status, 500);
  assert.equal(table.find('ROLE#empty', 'PERM#telescopes:manage'), undefined);
  assert.equal(lastAudit().action, 'role.delete');
  // The marker is cleared, so the deletion can be retried at once.
  assert.equal(table.find('ROLE#empty', 'META'), undefined);
});

// ------------------------------------------------------------ role deletion marker (T-052)

const FRESH_MARKER = '2026-12-09T11:59:00.000Z';
const STALE_MARKER = '2026-12-09T11:50:00.000Z';

test('DELETE roles/{role}: a member added before the marker is seen by the second check (409 has_members)', async () => {
  const real = cognito.send.bind(cognito);
  let checks = 0;
  cognito.send = async (cmd: unknown) => {
    const out = await real(cmd);
    // Someone joins right after the first member check.
    if ((cmd as object).constructor.name === 'ListUsersInGroupCommand' && checks++ === 0) cognito.groups.get('empty')!.members.push('u2-name');
    return out;
  };
  const r = await call('DELETE /api/admin/roles/{role}', { path: { role: 'empty' } });
  assert.equal(r.status, 409);
  assert.equal(r.body.error, 'has_members');
  assert.equal(checks, 2);
  assert.deepEqual(cognito.groups.get('empty')!.members, ['u2-name']);
  // The marker was set, then cleared.
  assert.equal(table.find('ROLE#empty', 'META'), undefined);
  assertNoChange();
});

test('PUT users/{sub}/roles: a role being deleted takes no members (409 role_deleting)', async () => {
  table.put({ pk: 'ROLE#empty', sk: 'META', deleting: FRESH_MARKER });
  const r = await call('PUT /api/admin/users/{sub}/roles', { path: { sub: 'u2' }, body: { roles: ['empty'] } });
  assert.equal(r.status, 409);
  assert.equal(r.body.error, 'role_deleting');
  assert.ok(!cognito.calls.includes('AdminAddUserToGroupCommand'));
  assertNoChange();
});

test('PUT users/{sub}/roles: a deletion that starts during the add makes it undo itself (409 role_deleting)', async () => {
  const real = cognito.send.bind(cognito);
  cognito.send = async (cmd: unknown) => {
    // The deletion sets its marker between the add's two checks.
    if ((cmd as object).constructor.name === 'AdminAddUserToGroupCommand') table.put({ pk: 'ROLE#empty', sk: 'META', deleting: new Date(NOW).toISOString() });
    return real(cmd);
  };
  const r = await call('PUT /api/admin/users/{sub}/roles', { path: { sub: 'u3' }, body: { roles: ['empty'] } });
  assert.equal(r.status, 409);
  assert.equal(r.body.error, 'role_deleting');
  // Every applied change is undone: removed from empty, back in observers.
  assert.deepEqual(cognito.groupsOf('u3-name'), ['observers']);
  assertNoChange();
  // So the deletion, which has passed its member check, drops nobody.
  assert.deepEqual(cognito.groups.get('empty')!.members, []);
});

test('PUT users/{sub}/roles: if undoing an add to a role being deleted fails, 500 partially_applied names the fix', async () => {
  const real = cognito.send.bind(cognito);
  cognito.send = async (cmd: unknown) => {
    if ((cmd as object).constructor.name === 'AdminAddUserToGroupCommand') table.put({ pk: 'ROLE#empty', sk: 'META', deleting: new Date(NOW).toISOString() });
    if ((cmd as object).constructor.name === 'AdminRemoveUserFromGroupCommand') throw awsError('TooManyRequestsException');
    return real(cmd);
  };
  const r = await call('PUT /api/admin/users/{sub}/roles', { path: { sub: 'u2' }, body: { roles: ['empty'] } });
  assert.equal(r.status, 500);
  assert.equal(r.body.error, 'partially_applied');
  assert.match(r.body.message, /u2/);
  assert.ok(errors.length > 0);
  assert.ok(!JSON.stringify(errors).includes('ada@example.test'));
  assert.ok(!JSON.stringify(errors).includes('u2-name'));
});

test('a stale deletion marker (a crashed deletion) lets adds proceed and is taken over by the next deletion', async () => {
  table.put({ pk: 'ROLE#empty', sk: 'META', deleting: STALE_MARKER });
  const add = await call('PUT /api/admin/users/{sub}/roles', { path: { sub: 'u2' }, body: { roles: ['empty'] } });
  assert.equal(add.status, 200);
  assert.deepEqual(cognito.groupsOf('u2-name'), ['empty']);
  cognito.groups.get('empty')!.members = [];
  const del = await call('DELETE /api/admin/roles/{role}', { path: { role: 'empty' } });
  assert.equal(del.status, 200);
  assert.equal(cognito.groups.has('empty'), false);
  assert.equal(table.find('ROLE#empty', 'META'), undefined);
});

test('DELETE roles/{role}: a fresh marker of another deletion refuses a second one (409 role_deleting)', async () => {
  table.put({ pk: 'ROLE#empty', sk: 'META', deleting: FRESH_MARKER });
  const r = await call('DELETE /api/admin/roles/{role}', { path: { role: 'empty' } });
  assert.equal(r.status, 409);
  assert.equal(r.body.error, 'role_deleting');
  assert.ok(cognito.groups.has('empty'));
  // The other deletion's marker stays.
  assert.equal(table.find('ROLE#empty', 'META')!.deleting, FRESH_MARKER);
  assertNoChange();
});

test('DELETE roles/{role}: a marker taken over meanwhile cancels the deletion', async () => {
  const real = table.send.bind(table);
  table.send = async (cmd: unknown) => {
    if (cmd instanceof TransactWriteCommand) table.find('ROLE#empty', 'META')!.deleting = '2026-12-09T13:00:00.000Z';
    return real(cmd);
  };
  const r = await call('DELETE /api/admin/roles/{role}', { path: { role: 'empty' } });
  assert.equal(r.status, 409);
  assert.ok(cognito.groups.has('empty'));
  assert.ok(!cognito.calls.includes('DeleteGroupCommand'));
  // Not our marker any more, so it is left alone.
  assert.equal(table.find('ROLE#empty', 'META')!.deleting, '2026-12-09T13:00:00.000Z');
});

test('PUT roles/{role}/permissions adds and removes grants, with an audit entry and a version bump', async () => {
  const r = await call('PUT /api/admin/roles/{role}/permissions', {
    path: { role: 'observers' },
    body: { permissions: ['telescopes:manage', 'telescopes:manage'] },
  });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { name: 'observers', permissions: ['telescopes:manage'] });
  assert.equal(table.find('ROLE#observers', 'PERM#observations:submit'), undefined);
  const grant = table.find('ROLE#observers', 'PERM#telescopes:manage')!;
  assert.equal(grant.grantedBy, ADMIN_SUB);
  const entry = lastAudit();
  assert.equal(entry.action, 'role.permissions.set');
  assert.equal(entry.target, 'ROLE#observers');
  assert.deepEqual(entry.before, { permissions: ['observations:submit'] });
  assert.deepEqual(entry.after, { permissions: ['telescopes:manage'] });
  // The use counts move inside the transaction, conditional on the permission
  // existing, so a concurrent retire cannot slip in.
  const tx = table.transactions.at(-1)!;
  const countOf = (pk: string) => tx.find((op) => ((op.Update as Item | undefined)?.Key as Item | undefined)?.pk === pk)?.Update as Item;
  assert.equal(countOf('PERM#telescopes:manage').ConditionExpression, 'attribute_exists(pk)');
  assert.deepEqual(countOf('PERM#telescopes:manage').ExpressionAttributeValues, { ':delta': 1 });
  assert.deepEqual(countOf('PERM#observations:submit').ExpressionAttributeValues, { ':delta': -1 });
  assert.equal(uses('telescopes:manage'), 1);
  assert.equal(uses('observations:submit'), 2);
});

test('PUT roles/{role}/permissions with no change writes nothing', async () => {
  const r = await call('PUT /api/admin/roles/{role}/permissions', { path: { role: 'observers' }, body: { permissions: ['observations:submit'] } });
  assert.equal(r.status, 200);
  assertNoChange();
});

test('PUT roles/{role}/permissions refuses unknown, invalid and ungrantable permissions', async () => {
  const unknown = await call('PUT /api/admin/roles/{role}/permissions', { path: { role: 'observers' }, body: { permissions: ['ghost', 'telescopes:manage'] } });
  assert.equal(unknown.status, 400);
  assert.equal(unknown.body.error, 'unknown_permission');
  assert.match(unknown.body.message, /ghost/);
  const auth = await call('PUT /api/admin/roles/{role}/permissions', { path: { role: 'observers' }, body: { permissions: ['authenticated'] } });
  assert.equal(auth.status, 400);
  assert.equal(auth.body.error, 'reserved_permission');
  for (const permissions of [undefined, 'admin', [3], ['Bad'], Array.from({ length: 51 }, (_, i) => `p${i}`)]) {
    const r = await call('PUT /api/admin/roles/{role}/permissions', { path: { role: 'observers' }, body: { permissions } });
    assert.equal(r.status, 400, JSON.stringify(permissions));
  }
  assert.equal((await call('PUT /api/admin/roles/{role}/permissions', { path: { role: 'nope' }, body: { permissions: [] } })).status, 404);
  assertNoChange();
});

test('PUT roles/admin/permissions refuses removing admin, and allows adding to it', async () => {
  for (const permissions of [[], ['telescopes:manage']]) {
    const r = await call('PUT /api/admin/roles/{role}/permissions', { path: { role: 'admin' }, body: { permissions } });
    assert.equal(r.status, 409);
    assert.equal(r.body.error, 'admin_floor');
  }
  assertNoChange();
  const ok = await call('PUT /api/admin/roles/{role}/permissions', { path: { role: 'admin' }, body: { permissions: ['admin', 'telescopes:manage'] } });
  assert.equal(ok.status, 200);
  assert.ok(table.find('ROLE#admin', 'PERM#admin'));
  assert.ok(table.find('ROLE#admin', 'PERM#telescopes:manage'));
  lastAudit();
});

test('PUT roles/{role}/permissions: a permission retired meanwhile cancels the transaction (409)', async () => {
  // Passes the existence read, then disappears before the transaction.
  const realGet = table.find.bind(table);
  let reads = 0;
  table.find = (pk, sk) => {
    if (pk === 'PERM#telescopes:manage' && sk === 'META' && reads++ === 0) {
      const item = realGet(pk, sk);
      table.items = table.items.filter((i) => i !== item);
      return item;
    }
    return realGet(pk, sk);
  };
  const r = await call('PUT /api/admin/roles/{role}/permissions', { path: { role: 'observers' }, body: { permissions: ['telescopes:manage'] } });
  assert.equal(r.status, 409);
  assert.equal(r.body.error, 'conflict');
  assert.ok(table.find('ROLE#observers', 'PERM#observations:submit'));
  assertNoChange();
});

// ------------------------------------------------------------ routes

test('GET routes joins API Gateway routes (all pages) with requirements, flags unmapped and lists stale ones', async () => {
  const r = await call('GET /api/admin/routes');
  assert.equal(r.status, 200);
  assert.deepEqual(apigw.apiIds, ['api1', 'api1', 'api1']);
  assert.deepEqual(r.body.routes, [
    { routeKey: 'GET /api/admin/roles', authorizer: true, permissions: ['admin'], unmapped: false, adminFloor: true },
    { routeKey: 'GET /api/profile', authorizer: true, permissions: ['authenticated'], unmapped: false, adminFloor: false },
    { routeKey: 'GET /api/telescopes', authorizer: true, permissions: [], unmapped: true, adminFloor: false },
    { routeKey: 'POST /api/auth/login', authorizer: false, permissions: [], unmapped: false, adminFloor: false },
    { routeKey: 'POST /api/observations', authorizer: true, permissions: ['observations:submit'], unmapped: false, adminFloor: false },
  ]);
  assert.deepEqual(r.body.stale, [{ routeKey: 'GET /api/admin/old', permissions: ['admin'] }]);
});

test('PUT routes/{routeKey} sets requirements (percent-encoded key), with an audit entry and a version bump', async () => {
  const r = await call('PUT /api/admin/routes/{routeKey}', {
    path: { routeKey: encodeURIComponent('GET /api/telescopes') },
    body: { permissions: ['telescopes:manage', 'authenticated'] },
  });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { routeKey: 'GET /api/telescopes', permissions: ['authenticated', 'telescopes:manage'] });
  const item = table.find('ROUTE#GET /api/telescopes', 'META')!;
  assert.deepEqual(item.permissions, new Set(['authenticated', 'telescopes:manage']));
  assert.equal(item.updatedBy, ADMIN_SUB);
  const entry = lastAudit();
  assert.equal(entry.action, 'route.permissions.set');
  assert.equal(entry.target, 'ROUTE#GET /api/telescopes');
  assert.deepEqual(entry.before, { permissions: [] });
  assert.deepEqual(entry.after, { permissions: ['authenticated', 'telescopes:manage'] });
});

test('PUT routes/{routeKey} with an empty list removes the requirement (the route becomes unmapped)', async () => {
  const r = await call('PUT /api/admin/routes/{routeKey}', { path: { routeKey: 'POST /api/observations' }, body: { permissions: [] } });
  assert.equal(r.status, 200);
  assert.equal(table.find('ROUTE#POST /api/observations', 'META'), undefined);
  const entry = lastAudit();
  assert.deepEqual(entry.before, { permissions: ['observations:submit'] });
  assert.deepEqual(entry.after, { permissions: [] });
});

test('PUT routes/{routeKey} refuses unknown permissions and bad route keys', async () => {
  const unknown = await call('PUT /api/admin/routes/{routeKey}', { path: { routeKey: 'GET /api/telescopes' }, body: { permissions: ['ghost'] } });
  assert.equal(unknown.status, 400);
  assert.equal(unknown.body.error, 'unknown_permission');
  for (const routeKey of ['GET', 'FETCH /x', 'GET api/x', 'GET /a b']) {
    const r = await call('PUT /api/admin/routes/{routeKey}', { path: { routeKey: encodeURIComponent(routeKey) }, body: { permissions: ['authenticated'] } });
    assert.equal(r.status, 400, routeKey);
    assert.equal(r.body.error, 'invalid_routeKey');
  }
  assert.equal((await call('PUT /api/admin/routes/{routeKey}', { path: { routeKey: 'GET /x' }, body: { permissions: 'admin' } })).status, 400);
  assertNoChange();
});

test('PUT routes/{routeKey}: an /api/admin route must keep admin', async () => {
  for (const permissions of [[], ['telescopes:manage'], ['authenticated']]) {
    const r = await call('PUT /api/admin/routes/{routeKey}', { path: { routeKey: 'GET /api/admin/roles' }, body: { permissions } });
    assert.equal(r.status, 409, JSON.stringify(permissions));
    assert.equal(r.body.error, 'admin_floor');
  }
  assertNoChange();
  const ok = await call('PUT /api/admin/routes/{routeKey}', { path: { routeKey: 'GET /api/admin/roles' }, body: { permissions: ['admin', 'telescopes:manage'] } });
  assert.equal(ok.status, 200);
  lastAudit();
});

test('PUT routes/{routeKey}: the requirement of an admin route that no longer exists can be cleared', async () => {
  const r = await call('PUT /api/admin/routes/{routeKey}', { path: { routeKey: 'GET /api/admin/old' }, body: { permissions: [] } });
  assert.equal(r.status, 200);
  assert.equal(table.find('ROUTE#GET /api/admin/old', 'META'), undefined);
  assert.equal(lastAudit().target, 'ROUTE#GET /api/admin/old');
});

test('PUT routes/{routeKey} with no change writes nothing', async () => {
  const r = await call('PUT /api/admin/routes/{routeKey}', { path: { routeKey: 'GET /api/profile' }, body: { permissions: ['authenticated'] } });
  assert.equal(r.status, 200);
  const none = await call('PUT /api/admin/routes/{routeKey}', { path: { routeKey: 'GET /api/telescopes' }, body: { permissions: [] } });
  assert.equal(none.status, 200);
  assertNoChange();
});

// ------------------------------------------------------------ audit

test('GET audit returns a month newest first, a page at a time', async () => {
  for (let i = 0; i < 5; i++) table.put({ pk: 'AUDIT#2026-11', sk: `2026-11-0${i + 1}T00:00:00.000Z#id${i}`, at: `2026-11-0${i + 1}`, actorSub: 'a', action: `x${i}`, target: 't' });
  table.put({ pk: 'AUDIT#2026-10', sk: '2026-10-01T00:00:00.000Z#old', actorSub: 'a', action: 'old', target: 't' });
  table.pageSize = 100;

  const first = await call('GET /api/admin/audit', { query: { month: '2026-11', limit: '2' } });
  assert.equal(first.status, 200);
  assert.equal(first.body.month, '2026-11');
  assert.deepEqual(first.body.entries.map((e: { action: string }) => e.action), ['x4', 'x3']);
  assert.ok(first.body.next);
  const second = await call('GET /api/admin/audit', { query: { month: '2026-11', limit: '2', cursor: first.body.next } });
  assert.deepEqual(second.body.entries.map((e: { action: string }) => e.action), ['x2', 'x1']);
  const third = await call('GET /api/admin/audit', { query: { month: '2026-11', limit: '2', cursor: second.body.next } });
  assert.deepEqual(third.body.entries.map((e: { action: string }) => e.action), ['x0']);
  assert.equal(third.body.next, null);
  assert.deepEqual(Object.keys(third.body.entries[0]).sort(), ['action', 'actorSub', 'at', 'id', 'target']);
});

test('GET audit defaults to the current month and shows the entries of changes made', async () => {
  await call('POST /api/admin/permissions', { body: { name: 'reports:read', description: 'Read reports' } });
  await call('DELETE /api/admin/permissions/{name}', { path: { name: 'reports:read' } });
  const r = await call('GET /api/admin/audit');
  assert.equal(r.status, 200);
  assert.equal(r.body.month, '2026-12');
  assert.deepEqual(r.body.entries.map((e: { action: string }) => e.action), ['permission.retire', 'permission.create']);
  assert.equal(r.body.entries[1].actorSub, ADMIN_SUB);
  assert.deepEqual(r.body.entries[1].after, { description: 'Read reports' });
  assert.equal(table.version, 7);
});

test('GET audit refuses a bad month, limit or cursor', async () => {
  const bad: Record<string, string>[] = [{ month: '2026-13' }, { month: '26-12' }, { month: 'x' }, { limit: '0' }, { limit: '101' }, { limit: 'abc' }, { cursor: 'not-a-cursor' }];
  for (const query of bad) {
    const r = await call('GET /api/admin/audit', { query });
    assert.equal(r.status, 400, JSON.stringify(query));
  }
  // A cursor from another month is refused.
  const other = Buffer.from(JSON.stringify({ pk: 'AUDIT#2026-11', sk: 'x' })).toString('base64url');
  const r = await call('GET /api/admin/audit', { query: { month: '2026-12', cursor: other } });
  assert.equal(r.status, 400);
  assert.equal(r.body.error, 'invalid_cursor');
});

test('GET audit returns a people map: each sub once, null for unknown, nothing for pseudonyms', async () => {
  const put = (i: number, actorSub: string, targetSub?: string) =>
    table.put({ pk: 'AUDIT#2026-11', sk: `2026-11-0${i}T00:00:00.000Z#id${i}`, at: `2026-11-0${i}`, actorSub, action: 'x', target: 't', ...(targetSub ? { targetSub } : {}) });
  put(1, ADMIN_SUB, 'u2');
  put(2, ADMIN_SUB, 'gone-sub');
  put(3, 'deleted-user-1234', 'deleted-user-5678');
  put(4, 'u3', 'u2');
  table.pageSize = 100;
  cognito.calls.length = 0;
  cognito.inputs.length = 0;
  const r = await call('GET /api/admin/audit', { query: { month: '2026-11' } });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.people, {
    [ADMIN_SUB]: { name: 'Root', email: 'root@example.test' },
    u2: { name: 'Ada', email: 'ada@example.test' },
    u3: { name: null, email: 'adam@example.test' },
    'gone-sub': null,
  });
  // One lookup per distinct real sub; pseudonyms are never looked up.
  assert.equal(cognito.calls.length, 4);
  assert.ok(cognito.inputs.every((i) => !String(i.Filter).includes('deleted-user-')));
});

// ------------------------------------------------------------ users

const NOW_SECONDS = Math.floor(NOW / 1000);

/** The user's tokensValidAfter, as the authorizer reads it (epoch seconds). */
function tokensValidAfter(sub: string) {
  return table.find(`USER#${sub}`, 'META')?.tokensValidAfter as number | undefined;
}

test('GET users searches by email prefix (at most 20) and returns sub, email, name and status', async () => {
  const r = await call('GET /api/admin/users', { query: { q: 'Ada' } });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.users, [
    { sub: 'u2', email: 'ada@example.test', name: 'Ada', status: 'CONFIRMED', enabled: true },
    { sub: 'u3', email: 'adam@example.test', name: null, status: 'CONFIRMED', enabled: true },
  ]);
  const listUsers = cognito.inputs[cognito.calls.indexOf('ListUsersCommand')];
  assert.equal(listUsers.Filter, 'email ^= "ada"');
  assert.equal(listUsers.Limit, 20);
  assert.equal(listUsers.UserPoolId, 'pool');
  // The Cognito username is never returned.
  assert.ok(!JSON.stringify(r.body).includes('u2-name'));
  assertNoChange();
});

test('GET users refuses a missing, overlong or filter-breaking q', async () => {
  for (const q of [undefined, '', '   ', 'a'.repeat(101), 'a"', 'a\\', 'a"; sub ^= "', 'a\nb']) {
    const r = await call('GET /api/admin/users', { query: q === undefined ? undefined : { q } });
    assert.equal(r.status, 400, JSON.stringify(q));
    assert.equal(r.body.error, 'invalid_q');
  }
  assert.ok(!cognito.calls.includes('ListUsersCommand'));
});

test('GET users/{sub} returns groups, direct and effective permissions, and MFA status', async () => {
  cognito.groups.get('observers')!.members.push('u2-name');
  putGrant('ROLE#observers', 'telescopes:manage');
  const r = await call('GET /api/admin/users/{sub}', { path: { sub: 'u2' } });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, {
    sub: 'u2',
    email: 'ada@example.test',
    name: 'Ada',
    status: 'CONFIRMED',
    enabled: true,
    roles: ['observers'],
    providerGroups: [],
    directPermissions: ['observations:submit'],
    effectivePermissions: ['authenticated', 'observations:submit', 'telescopes:manage'],
    permissions: [
      { name: 'authenticated', sources: [{ kind: 'implicit' }], excludedBy: [] },
      { name: 'observations:submit', sources: [{ kind: 'direct' }, { kind: 'role', role: 'observers' }], excludedBy: [] },
      { name: 'telescopes:manage', sources: [{ kind: 'role', role: 'observers' }], excludedBy: [] },
    ],
    mfa: { enabled: false, methods: [], preferred: null },
  });
  // AdminGetUser and AdminListGroupsForUser are called with the username, not the sub.
  for (const name of ['AdminGetUserCommand', 'AdminListGroupsForUserCommand']) {
    assert.equal(cognito.inputs[cognito.calls.indexOf(name)].Username, 'u2-name');
  }

  const admin = await call('GET /api/admin/users/{sub}', { path: { sub: ADMIN_SUB } });
  assert.deepEqual(admin.body.roles, ['admin']);
  assert.deepEqual(admin.body.effectivePermissions, ['admin', 'authenticated']);
  assert.deepEqual(admin.body.mfa, { enabled: true, methods: ['SOFTWARE_TOKEN_MFA'], preferred: 'SOFTWARE_TOKEN_MFA' });
});

test('GET users/{sub} pages through many groups', async () => {
  for (const g of ['a1', 'a2', 'a3']) cognito.groups.set(g, { description: g, members: ['u3-name'] });
  const r = await call('GET /api/admin/users/{sub}', { path: { sub: 'u3' } });
  assert.deepEqual(r.body.roles, ['a1', 'a2', 'a3', 'observers']);
});

test('user routes answer 404 for an unknown sub and 400 for a malformed one', async () => {
  const routes: [string, unknown][] = [
    ['GET /api/admin/users/{sub}', undefined],
    ['PUT /api/admin/users/{sub}/roles', { roles: [] }],
    ['PUT /api/admin/users/{sub}/permissions', { permissions: [] }],
    ['POST /api/admin/users/{sub}/revoke', undefined],
    ['POST /api/admin/users/{sub}/signout', undefined],
  ];
  for (const [key, body] of routes) {
    const missing = await call(key, { path: { sub: 'nobody' }, body });
    assert.equal(missing.status, 404, key);
    assert.equal(missing.body.error, 'not_found');
    const malformed = await call(key, { path: { sub: 'x" or sub ^= "' }, body });
    assert.equal(malformed.status, 400, key);
    assert.equal(malformed.body.error, 'invalid_sub');
  }
  assertNoChange();
  assert.deepEqual(sessionsDeleted, []);
});

test('PUT users/{sub}/roles adds and removes groups in Cognito, sets tokensValidAfter, and audits it', async () => {
  cognito.groups.set('researchers', { description: 'Research', members: ['u3-name'] });
  const r = await call('PUT /api/admin/users/{sub}/roles', { path: { sub: 'u3' }, body: { roles: ['empty', 'researchers', 'empty'] } });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { sub: 'u3', roles: ['empty', 'researchers'] });
  assert.deepEqual(cognito.groupsOf('u3-name'), ['empty', 'researchers']);
  assert.equal(tokensValidAfter('u3'), NOW_SECONDS);
  // The new tokensValidAfter is in the audited transaction.
  assert.ok(table.transactions.at(-1)!.some((op) => ((op.Update as Item | undefined)?.Key as Item | undefined)?.pk === 'USER#u3'));
  const entry = lastAudit();
  assert.equal(entry.action, 'user.roles.set');
  assert.equal(entry.target, 'USER#u3');
  assert.equal(entry.targetSub, 'u3');
  assert.deepEqual(entry.before, { roles: ['observers', 'researchers'] });
  assert.deepEqual(entry.after, { roles: ['empty', 'researchers'] });
  // Removals go first, then additions; each with the user's username.
  const changes = cognito.calls
    .map((c, i) => [c, cognito.inputs[i]] as const)
    .filter(([c]) => c === 'AdminRemoveUserFromGroupCommand' || c === 'AdminAddUserToGroupCommand');
  assert.deepEqual(changes.map(([c, i]) => [c, i.GroupName, i.Username]), [
    ['AdminRemoveUserFromGroupCommand', 'observers', 'u3-name'],
    ['AdminAddUserToGroupCommand', 'empty', 'u3-name'],
  ]);
});

test('PUT users/{sub}/roles with no change writes nothing and leaves tokensValidAfter alone', async () => {
  const r = await call('PUT /api/admin/users/{sub}/roles', { path: { sub: 'u3' }, body: { roles: ['observers'] } });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.roles, ['observers']);
  assertNoChange();
  assert.equal(tokensValidAfter('u3'), undefined);
});

test('PUT users/{sub}/roles refuses unknown and invalid roles before changing anything', async () => {
  const unknown = await call('PUT /api/admin/users/{sub}/roles', { path: { sub: 'u3' }, body: { roles: ['observers', 'ghosts'] } });
  assert.equal(unknown.status, 404);
  for (const body of [{}, { roles: 'observers' }, { roles: ['bad name'] }, { roles: [7] }, { roles: Array.from({ length: 51 }, (_, i) => `r${i}`) }]) {
    const r = await call('PUT /api/admin/users/{sub}/roles', { path: { sub: 'u3' }, body });
    assert.equal(r.status, 400, JSON.stringify(body).slice(0, 60));
    assert.equal(r.body.error, 'invalid_roles');
  }
  assert.ok(!cognito.calls.includes('AdminAddUserToGroupCommand'));
  assert.ok(!cognito.calls.includes('AdminRemoveUserFromGroupCommand'));
  assertNoChange();
});

test('PUT users/{sub}/roles refuses removing the last member of admin', async () => {
  cognito.groups.get('admin')!.members = ['u2-name'];
  const r = await call('PUT /api/admin/users/{sub}/roles', { path: { sub: 'u2' }, body: { roles: [] } });
  assert.equal(r.status, 409);
  assert.equal(r.body.error, 'last_admin');
  assert.deepEqual(cognito.groupsOf('u2-name'), ['admin']);
  assertNoChange();
});

test('PUT users/{sub}/roles lets an admin remove another admin while one remains', async () => {
  cognito.groups.get('admin')!.members.push('u2-name');
  const r = await call('PUT /api/admin/users/{sub}/roles', { path: { sub: 'u2' }, body: { roles: ['observers'] } });
  assert.equal(r.status, 200);
  assert.deepEqual(cognito.groupsOf('u2-name'), ['observers']);
  assert.deepEqual(cognito.groups.get('admin')!.members, ['root']);
  assert.equal(lastAudit().action, 'user.roles.set');
});

test('PUT users/{sub}/roles refuses an admin removing their own admin role, even with other admins', async () => {
  cognito.groups.get('admin')!.members.push('u2-name');
  const r = await call('PUT /api/admin/users/{sub}/roles', { path: { sub: ADMIN_SUB }, body: { roles: ['observers'] } });
  assert.equal(r.status, 409);
  assert.equal(r.body.error, 'self_lockout');
  assert.deepEqual(cognito.groupsOf('root'), ['admin']);
  assertNoChange();
  // Adding a role to yourself is fine.
  const add = await call('PUT /api/admin/users/{sub}/roles', { path: { sub: ADMIN_SUB }, body: { roles: ['admin', 'observers'] } });
  assert.equal(add.status, 200);
  assert.deepEqual(cognito.groupsOf('root'), ['admin', 'observers']);
});

test('PUT users/{sub}/roles: a partial Cognito failure reports what was applied and audits only that', async () => {
  cognito.groups.set('researchers', { description: 'Research', members: [] });
  cognito.failGroup = { command: 'AdminAddUserToGroupCommand', group: 'researchers', error: 'TooManyRequestsException' };
  // Remove observers (succeeds), add empty (succeeds), add researchers (fails).
  const r = await call('PUT /api/admin/users/{sub}/roles', { path: { sub: 'u3' }, body: { roles: ['empty', 'researchers'] } });
  assert.equal(r.status, 502);
  assert.equal(r.body.error, 'partial_failure');
  assert.deepEqual(r.body.applied, { added: ['empty'], removed: ['observers'] });
  assert.deepEqual(r.body.failed, { role: 'researchers', change: 'add', error: 'TooManyRequestsException' });
  assert.deepEqual(r.body.roles, ['empty']);
  assert.deepEqual(cognito.groupsOf('u3-name'), ['empty']);
  // What did change is recorded, and takes effect on the user's next call.
  const entry = lastAudit();
  assert.deepEqual(entry.before, { roles: ['observers'] });
  assert.deepEqual(entry.after, { roles: ['empty'], incomplete: true });
  assert.equal(tokensValidAfter('u3'), NOW_SECONDS);
});

test('PUT users/{sub}/roles: a failure of the first Cognito change applies nothing and records nothing', async () => {
  cognito.fail.AdminRemoveUserFromGroupCommand = 'TooManyRequestsException';
  const r = await call('PUT /api/admin/users/{sub}/roles', { path: { sub: 'u3' }, body: { roles: ['empty'] } });
  assert.equal(r.status, 500);
  assert.deepEqual(cognito.groupsOf('u3-name'), ['observers']);
  assertNoChange();
  assert.equal(tokensValidAfter('u3'), undefined);
});

test('PUT users/{sub}/permissions sets direct grants with an audit entry, without touching tokensValidAfter', async () => {
  const r = await call('PUT /api/admin/users/{sub}/permissions', { path: { sub: 'u2' }, body: { permissions: ['telescopes:manage'] } });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { sub: 'u2', permissions: ['telescopes:manage'] });
  assert.ok(table.find('USER#u2', 'PERM#telescopes:manage'));
  assert.equal(table.find('USER#u2', 'PERM#observations:submit'), undefined);
  assert.equal(table.find('USER#u2', 'PERM#telescopes:manage')!.grantedBy, ADMIN_SUB);
  assert.equal(tokensValidAfter('u2'), undefined);
  const entry = lastAudit();
  assert.equal(entry.action, 'user.permissions.set');
  assert.equal(entry.targetSub, 'u2');
  assert.deepEqual(entry.before, { permissions: ['observations:submit'] });
  assert.deepEqual(entry.after, { permissions: ['telescopes:manage'] });
  assert.ok(!cognito.calls.some((c) => c.startsWith('AdminAdd') || c.startsWith('AdminRemove')));
});

test('PUT users/{sub}/permissions refuses unknown, invalid and ungrantable permissions', async () => {
  for (const [permissions, error] of [
    [['ghost:read'], 'unknown_permission'],
    [['Bad Name'], 'invalid_permission'],
    [['authenticated'], 'reserved_permission'],
    ['admin', 'invalid_permissions'],
  ] as const) {
    const r = await call('PUT /api/admin/users/{sub}/permissions', { path: { sub: 'u2' }, body: { permissions } });
    assert.equal(r.status, 400, JSON.stringify(permissions));
    assert.equal(r.body.error, error);
  }
  assertNoChange();
});

test('PUT users/{sub}/permissions refuses an admin removing their own admin grant', async () => {
  table.put({ pk: `USER#${ADMIN_SUB}`, sk: 'PERM#admin' });
  const r = await call('PUT /api/admin/users/{sub}/permissions', { path: { sub: ADMIN_SUB }, body: { permissions: [] } });
  assert.equal(r.status, 409);
  assert.equal(r.body.error, 'self_lockout');
  assert.ok(table.find(`USER#${ADMIN_SUB}`, 'PERM#admin'));
  assertNoChange();
  // Another admin's direct admin grant can be removed (they keep the role or not; the role floor is separate).
  putGrant('USER#u2', 'admin');
  const other = await call('PUT /api/admin/users/{sub}/permissions', { path: { sub: 'u2' }, body: { permissions: ['observations:submit'] } });
  assert.equal(other.status, 200);
  assert.equal(table.find('USER#u2', 'PERM#admin'), undefined);
});

test('PUT users/{sub}/permissions: a permission retired meanwhile cancels the transaction (409)', async () => {
  const real = table.send.bind(table);
  table.send = async (cmd: unknown) => {
    if (cmd instanceof TransactWriteCommand) table.items = table.items.filter((i) => i.pk !== 'PERM#telescopes:manage');
    return real(cmd);
  };
  const r = await call('PUT /api/admin/users/{sub}/permissions', { path: { sub: 'u2' }, body: { permissions: ['telescopes:manage'] } });
  assert.equal(r.status, 409);
  assert.equal(table.find('USER#u2', 'PERM#telescopes:manage'), undefined);
  assert.ok(table.find('USER#u2', 'PERM#observations:submit'));
});

test('POST users/{sub}/revoke sets tokensValidAfter to now, with an audit entry', async () => {
  table.put({ pk: 'USER#u3', sk: 'META', tokensValidAfter: 1 });
  const r = await call('POST /api/admin/users/{sub}/revoke', { path: { sub: 'u3' } });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { sub: 'u3', revoked: true });
  assert.equal(tokensValidAfter('u3'), NOW_SECONDS);
  const entry = lastAudit();
  assert.equal(entry.action, 'user.revoke');
  assert.equal(entry.targetSub, 'u3');
  // Revoking leaves the session alone: the user re-tokens invisibly.
  assert.ok(!cognito.calls.includes('AdminUserGlobalSignOutCommand'));
  assert.deepEqual(sessionsDeleted, []);
});

test('POST users/{sub}/signout audits first (pending), signs out of Cognito, deletes every session, ends current tokens, completes the entry', async () => {
  const r = await call('POST /api/admin/users/{sub}/signout', { path: { sub: 'u4' } });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { sub: 'u4', signedOut: true });
  assert.equal(cognito.users.get('google_u4')!.signedOut, true);
  assert.equal(cognito.inputs[cognito.calls.indexOf('AdminUserGlobalSignOutCommand')].Username, 'google_u4');
  assert.deepEqual(sessionsDeleted, ['u4']);
  assert.equal(tokensValidAfter('u4'), NOW_SECONDS);
  // Two transactions: the pending entry, then its completion with tokensValidAfter.
  assert.equal(table.transactions.length, 2);
  const [first, second] = table.transactions;
  const put = first.find((op) => op.Put)!.Put as Item;
  assert.equal((put.Item as Item).status, 'pending', 'written as pending before the sign-out');
  assert.ok(second.some((op) => ((op.Update as Item | undefined)?.Key as Item | undefined)?.pk === 'USER#u4'), 'tokensValidAfter with the completion');
  const [entry] = table.audit();
  assert.equal(table.audit().length, 1);
  assert.equal(entry.action, 'user.signout');
  assert.equal(entry.targetSub, 'u4');
  assert.equal(entry.actorSub, ADMIN_SUB);
  assert.equal(entry.status, 'done');
  assert.equal(table.version, 7);
  assert.equal((await call('GET /api/admin/audit')).body.entries[0].status, 'done');
});

test('POST users/{sub}/signout refuses signing yourself out through the admin API', async () => {
  const r = await call('POST /api/admin/users/{sub}/signout', { path: { sub: ADMIN_SUB } });
  assert.equal(r.status, 409);
  assert.equal(r.body.error, 'self_signout');
  assert.ok(!cognito.calls.includes('AdminUserGlobalSignOutCommand'));
  assert.deepEqual(sessionsDeleted, []);
  assertNoChange();
});

test('POST users/{sub}/signout: a Cognito failure stops before the sessions are deleted, and the entry says it failed', async () => {
  cognito.fail.AdminUserGlobalSignOutCommand = 'TooManyRequestsException';
  const r = await call('POST /api/admin/users/{sub}/signout', { path: { sub: 'u4' } });
  assert.equal(r.status, 500);
  assert.deepEqual(sessionsDeleted, []);
  assert.equal(tokensValidAfter('u4'), undefined);
  const [entry] = table.audit();
  assert.equal(table.audit().length, 1);
  assert.equal(entry.status, 'failed');
});

test('user changes appear in the audit log with their target sub', async () => {
  await call('POST /api/admin/users/{sub}/revoke', { path: { sub: 'u2' } });
  const r = await call('GET /api/admin/audit');
  assert.equal(r.body.entries[0].action, 'user.revoke');
  assert.equal(r.body.entries[0].targetSub, 'u2');
});

// ------------------------------------------------------------ feature flags

const flagItem = (name: string) => table.find(`FLAG#${name}`, 'META');

test('GET features lists every declared flag, off when nothing is stored, with its everyone precondition', async () => {
  const r = await call('GET /api/admin/features');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.stale, []);
  assert.deepEqual(r.body.flags.map((f: { name: string }) => f.name), ['contact', 'costs', 'help', 'observers', 'requests', 'researchers', 'responses', 'usage-counting']);
  const flag = (name: string) => r.body.flags.find((f: { name: string }) => f.name === name);
  assert.deepEqual(flag('researchers'), {
    name: 'researchers',
    description: 'Researcher applications: /researcher, review routes and tab',
    removeWith: 'T-024',
    state: 'off',
    roles: [],
    updatedAt: null,
    updatedBy: null,
    everyoneRequires: 'researcherNoticeInEffect',
    everyoneAllowed: false,
    everyoneBlockedReason: flag('researchers').everyoneBlockedReason,
  });
  assert.match(flag('researchers').everyoneBlockedReason, /Researcher Privacy Notice/);
  for (const name of ['usage-counting', 'contact', 'observers']) {
    assert.equal(flag(name).everyoneRequires, null, name);
    assert.equal(flag(name).everyoneAllowed, true, name);
    assert.equal(flag(name).everyoneBlockedReason, null, name);
  }
  assert.equal(flag('contact').removeWith, 'T-114');
  assertNoChange();
});

test('GET features shows stored states and last change, and whether everyone passes now', async () => {
  env.RESEARCHER_NOTICE_VERSION = '2026-12';
  table.put({ pk: 'FLAG#researchers', sk: 'META', state: 'roles', roles: new Set(['observers', 'beta']), updatedAt: '2026-12-08T00:00:00.000Z', updatedBy: ADMIN_SUB });
  table.put({ pk: 'FLAG#usage-counting', sk: 'META', state: 'everyone', updatedAt: '2026-12-07T00:00:00.000Z', updatedBy: 'other-admin' });
  const r = await call('GET /api/admin/features');
  const flag = (name: string) => r.body.flags.find((f: { name: string }) => f.name === name);
  const researchers = flag('researchers');
  const usage = flag('usage-counting');
  assert.deepEqual(
    { state: researchers.state, roles: researchers.roles, updatedAt: researchers.updatedAt, updatedBy: researchers.updatedBy },
    { state: 'roles', roles: ['beta', 'observers'], updatedAt: '2026-12-08T00:00:00.000Z', updatedBy: ADMIN_SUB },
  );
  assert.equal(researchers.everyoneAllowed, true);
  assert.equal(researchers.everyoneBlockedReason, null);
  assert.equal(usage.state, 'everyone');
  assert.equal(usage.updatedBy, 'other-admin');
});

test('GET features lists stored states of undeclared flags as stale', async () => {
  table.pageSize = 1;
  table.put({ pk: 'FLAG#old-beta', sk: 'META', state: 'everyone', updatedAt: '2026-11-01T00:00:00.000Z', updatedBy: ADMIN_SUB });
  table.put({ pk: 'FLAG#gone', sk: 'META', state: 'roles', roles: new Set(['observers']) });
  table.put({ pk: 'FLAG#researchers', sk: 'META', state: 'off' });
  const r = await call('GET /api/admin/features');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.stale, [
    { name: 'gone', state: 'roles', roles: ['observers'], updatedAt: null, updatedBy: null, stale: true },
    { name: 'old-beta', state: 'everyone', roles: [], updatedAt: '2026-11-01T00:00:00.000Z', updatedBy: ADMIN_SUB, stale: true },
  ]);
  assert.deepEqual(r.body.flags.map((f: { name: string }) => f.name), ['contact', 'costs', 'help', 'observers', 'requests', 'researchers', 'responses', 'usage-counting']);
});

test('PUT features/{name} sets roles, audited with a version bump that refreshes cached states', async () => {
  // A cache like the authorizer's: it sees the change once the version moves.
  let now = 0;
  const reader = new AuthzStore({ db: table.client, table: 'authz', clock: () => now, flagNames: ['researchers', 'usage-counting'] });
  assert.equal((await reader.snapshot())!.flags.get('researchers'), undefined);

  const r = await call('PUT /api/admin/features/{name}', { path: { name: 'researchers' }, body: { state: 'roles', roles: ['observers', 'admin', 'observers'] } });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { name: 'researchers', state: 'roles', roles: ['admin', 'observers'], updatedAt: r.body.updatedAt, updatedBy: ADMIN_SUB });
  const item = flagItem('researchers')!;
  assert.equal(item.state, 'roles');
  assert.deepEqual(item.roles, new Set(['admin', 'observers']));
  assert.equal(item.updatedBy, ADMIN_SUB);
  const entry = lastAudit();
  assert.equal(entry.action, 'flag.set');
  assert.equal(entry.target, 'FLAG#researchers');
  assert.deepEqual(entry.before, { state: 'off', roles: [] });
  assert.deepEqual(entry.after, { state: 'roles', roles: ['admin', 'observers'] });
  assert.deepEqual(cognito.calls.filter((c) => c === 'GetGroupCommand').length, 2);

  now += 10_000;
  assert.deepEqual((await reader.snapshot())!.flags.get('researchers'), { state: 'roles', roles: ['admin', 'observers'] });
});

test('PUT features/{name} sets everyone and off; off keeps the last change and drops roles', async () => {
  table.put({ pk: 'FLAG#usage-counting', sk: 'META', state: 'roles', roles: new Set(['observers']) });
  let r = await call('PUT /api/admin/features/{name}', { path: { name: 'usage-counting' }, body: { state: 'everyone' } });
  assert.equal(r.status, 200);
  assert.equal(flagItem('usage-counting')!.state, 'everyone');
  assert.equal(flagItem('usage-counting')!.roles, undefined);
  assert.deepEqual(lastAudit().before, { state: 'roles', roles: ['observers'] });

  r = await call('PUT /api/admin/features/{name}', { path: { name: 'usage-counting' }, body: { state: 'off', roles: [] } });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.roles, []);
  const item = flagItem('usage-counting')!;
  assert.equal(item.state, 'off');
  assert.equal(item.updatedBy, ADMIN_SUB);
  const entry = lastAudit(6);
  assert.deepEqual(entry.before, { state: 'everyone', roles: [] });
  assert.deepEqual(entry.after, { state: 'off', roles: [] });
});

test('PUT features/{name} to everyone is refused with the reason while everyoneRequires fails', async () => {
  const r = await call('PUT /api/admin/features/{name}', { path: { name: 'researchers' }, body: { state: 'everyone' } });
  assert.equal(r.status, 409);
  assert.equal(r.body.error, 'precondition_failed');
  assert.equal(r.body.precondition, 'researcherNoticeInEffect');
  assert.match(r.body.message, /Researcher Privacy Notice is not in effect/);
  assertNoChange();

  // roles is still allowed, so a beta can test against the draft notice.
  const beta = await call('PUT /api/admin/features/{name}', { path: { name: 'researchers' }, body: { state: 'roles', roles: ['observers'] } });
  assert.equal(beta.status, 200);
});

test('PUT features/{name} to everyone passes once the precondition holds', async () => {
  env.RESEARCHER_NOTICE_VERSION = '2026-12';
  const r = await call('PUT /api/admin/features/{name}', { path: { name: 'researchers' }, body: { state: 'everyone' } });
  assert.equal(r.status, 200);
  assert.equal(flagItem('researchers')!.state, 'everyone');
  assert.equal(lastAudit().action, 'flag.set');
});

test('PUT features/{name} refuses undeclared flags', async () => {
  table.put({ pk: 'FLAG#old-beta', sk: 'META', state: 'off' });
  for (const name of ['old-beta', 'nope']) {
    const r = await call('PUT /api/admin/features/{name}', { path: { name }, body: { state: 'off' } });
    assert.equal(r.status, 404, name);
    assert.equal(r.body.error, 'not_found');
  }
  const r = await call('PUT /api/admin/features/{name}', { path: { name: 'Bad Name' }, body: { state: 'off' } });
  assert.equal(r.status, 400);
  assert.equal(r.body.error, 'invalid_name');
  assertNoChange();
});

test('PUT features/{name} validates state and roles', async () => {
  const cases: [unknown, string][] = [
    [{}, 'invalid_state'],
    [{ state: 'on' }, 'invalid_state'],
    [{ state: 'roles' }, 'invalid_roles'],
    [{ state: 'roles', roles: [] }, 'invalid_roles'],
    [{ state: 'roles', roles: 'observers' }, 'invalid_roles'],
    [{ state: 'roles', roles: ['bad role'] }, 'invalid_roles'],
    [{ state: 'everyone', roles: ['observers'] }, 'invalid_roles'],
    [{ state: 'off', roles: ['observers'] }, 'invalid_roles'],
  ];
  for (const [body, error] of cases) {
    const r = await call('PUT /api/admin/features/{name}', { path: { name: 'usage-counting' }, body });
    assert.equal(r.status, 400, JSON.stringify(body));
    assert.equal(r.body.error, error, JSON.stringify(body));
  }
  assertNoChange();
});

test('PUT features/{name} refuses roles that do not exist (Cognito GetGroup)', async () => {
  const r = await call('PUT /api/admin/features/{name}', { path: { name: 'usage-counting' }, body: { state: 'roles', roles: ['observers', 'beta', 'ghosts'] } });
  assert.equal(r.status, 400);
  assert.equal(r.body.error, 'unknown_role');
  assert.match(r.body.message, /beta, ghosts/);
  assert.ok(cognito.calls.includes('GetGroupCommand'));
  assert.equal(flagItem('usage-counting'), undefined);
  assertNoChange();
});

test('PUT features/{name}: a Cognito failure while checking roles is a 500 and writes nothing', async () => {
  cognito.fail.GetGroupCommand = 'TooManyRequestsException';
  const r = await call('PUT /api/admin/features/{name}', { path: { name: 'usage-counting' }, body: { state: 'roles', roles: ['observers'] } });
  assert.equal(r.status, 500);
  assertNoChange();
});

test('PUT features/{name} with the current state changes nothing', async () => {
  table.put({ pk: 'FLAG#usage-counting', sk: 'META', state: 'roles', roles: new Set(['observers']), updatedAt: '2026-12-08T00:00:00.000Z', updatedBy: 'x' });
  const r = await call('PUT /api/admin/features/{name}', { path: { name: 'usage-counting' }, body: { state: 'roles', roles: ['observers'] } });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { name: 'usage-counting', state: 'roles', roles: ['observers'], updatedAt: '2026-12-08T00:00:00.000Z', updatedBy: 'x' });
  assertNoChange();
});

test('DELETE features/{name} deletes a stale state, audited', async () => {
  table.put({ pk: 'FLAG#old-beta', sk: 'META', state: 'roles', roles: new Set(['observers']) });
  const r = await call('DELETE /api/admin/features/{name}', { path: { name: 'old-beta' } });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { name: 'old-beta', deleted: true });
  assert.equal(flagItem('old-beta'), undefined);
  const entry = lastAudit();
  assert.equal(entry.action, 'flag.delete');
  assert.equal(entry.target, 'FLAG#old-beta');
  assert.deepEqual(entry.before, { state: 'roles', roles: ['observers'] });
  assert.deepEqual((await call('GET /api/admin/features')).body.stale, []);
});

test('DELETE features/{name} refuses declared flags, and 404s when nothing is stored', async () => {
  table.put({ pk: 'FLAG#researchers', sk: 'META', state: 'everyone' });
  let r = await call('DELETE /api/admin/features/{name}', { path: { name: 'researchers' } });
  assert.equal(r.status, 409);
  assert.equal(r.body.error, 'declared');
  assert.ok(flagItem('researchers'));
  r = await call('DELETE /api/admin/features/{name}', { path: { name: 'never-stored' } });
  assert.equal(r.status, 404);
  r = await call('DELETE /api/admin/features/{name}', { path: { name: '../x' } });
  assert.equal(r.status, 400);
  assertNoChange();
});

test('flag changes appear in the audit log', async () => {
  await call('PUT /api/admin/features/{name}', { path: { name: 'usage-counting' }, body: { state: 'everyone' } });
  const r = await call('GET /api/admin/audit');
  assert.equal(r.body.entries[0].action, 'flag.set');
  assert.equal(r.body.entries[0].target, 'FLAG#usage-counting');
  assert.deepEqual(r.body.entries[0].after, { state: 'everyone', roles: [] });
});

// ------------------------------------------------------------ audited or undone (authorization.md §12)

/** Makes the next `times` audited transactions fail; `then` runs at the first failure. */
function failAuditedWrites(times: number, then?: () => void) {
  const real = table.send.bind(table);
  let left = times;
  table.send = async (cmd: unknown) => {
    if (cmd instanceof TransactWriteCommand && left > 0) {
      left--;
      then?.();
      then = undefined;
      throw awsError('ProvisionedThroughputExceededException');
    }
    return real(cmd);
  };
}

const RETRIES = [500, 1500];

function assertLoggedWithout(text: string, ...secrets: string[]) {
  const logged = JSON.stringify(errors);
  assert.ok(logged.includes(text), `logged: ${text}`);
  for (const secret of secrets) assert.ok(!logged.includes(secret), `not logged: ${secret}`);
}

test('POST roles: an audit write that fails once is retried, and the role is recorded once', async () => {
  failAuditedWrites(1);
  const r = await call('POST /api/admin/roles', { body: { name: 'researchers', description: 'Research staff' } });
  assert.equal(r.status, 201);
  assert.ok(cognito.groups.has('researchers'));
  assert.equal(table.audit().length, 1);
  assert.equal(lastAudit().action, 'role.create');
  assert.deepEqual(waits, [500]);
});

test('POST roles: an audit write that keeps failing deletes the group again (not_applied)', async () => {
  failAuditedWrites(3);
  const r = await call('POST /api/admin/roles', { body: { name: 'researchers', description: 'Research staff' } });
  assert.equal(r.status, 500);
  assert.equal(r.body.error, 'not_applied');
  assert.match(String(r.body.message), /Nothing changed/);
  assert.equal(cognito.groups.has('researchers'), false);
  assert.ok(cognito.calls.includes('DeleteGroupCommand'));
  assert.deepEqual(waits, RETRIES);
  assertNoChange();
});

test('POST roles: if deleting the group again fails too, it is logged and reported (partially_applied)', async () => {
  failAuditedWrites(3);
  cognito.fail.DeleteGroupCommand = 'TooManyRequestsException';
  const r = await call('POST /api/admin/roles', { body: { name: 'researchers', description: 'Research staff' } });
  assert.equal(r.status, 500);
  assert.equal(r.body.error, 'partially_applied');
  assert.match(String(r.body.message), /"researchers".*delete it/);
  assert.ok(cognito.groups.has('researchers'));
  assertLoggedWithout('not undone', 'root@example.test');
  assertNoChange();
});

test('PATCH roles/{role}: an audit write that fails once is retried, and recorded once', async () => {
  failAuditedWrites(1);
  const r = await call('PATCH /api/admin/roles/{role}', { path: { role: 'observers' }, body: { description: 'Amateur observers' } });
  assert.equal(r.status, 200);
  assert.equal(cognito.groups.get('observers')!.description, 'Amateur observers');
  assert.equal(table.audit().length, 1);
  assert.equal(lastAudit().action, 'role.describe');
});

test('PATCH roles/{role}: an audit write that keeps failing restores the description (not_applied)', async () => {
  failAuditedWrites(3);
  const r = await call('PATCH /api/admin/roles/{role}', { path: { role: 'observers' }, body: { description: 'Amateur observers' } });
  assert.equal(r.status, 500);
  assert.equal(r.body.error, 'not_applied');
  assert.equal(cognito.groups.get('observers')!.description, 'Observers');
  assert.equal(cognito.calls.filter((c) => c === 'UpdateGroupCommand').length, 2);
  assertNoChange();
});

test('PATCH roles/{role}: if restoring the description fails, it is logged and reported (partially_applied)', async () => {
  failAuditedWrites(3, () => {
    cognito.fail.UpdateGroupCommand = 'TooManyRequestsException';
  });
  const r = await call('PATCH /api/admin/roles/{role}', { path: { role: 'observers' }, body: { description: 'Amateur observers' } });
  assert.equal(r.status, 500);
  assert.equal(r.body.error, 'partially_applied');
  assert.match(String(r.body.message), /back to: "Observers"/);
  assert.equal(cognito.groups.get('observers')!.description, 'Amateur observers');
  assertLoggedWithout('not undone');
  assertNoChange();
});

test('PUT users/{sub}/roles: an audit write that fails once is retried, and recorded once', async () => {
  failAuditedWrites(1);
  const r = await call('PUT /api/admin/users/{sub}/roles', { path: { sub: 'u3' }, body: { roles: ['empty'] } });
  assert.equal(r.status, 200);
  assert.deepEqual(cognito.groupsOf('u3-name'), ['empty']);
  assert.equal(table.audit().length, 1);
  assert.equal(lastAudit().action, 'user.roles.set');
  assert.equal(tokensValidAfter('u3'), NOW_SECONDS);
});

test('PUT users/{sub}/roles: an audit write that keeps failing restores the groups (not_applied)', async () => {
  failAuditedWrites(3);
  const r = await call('PUT /api/admin/users/{sub}/roles', { path: { sub: 'u3' }, body: { roles: ['empty', 'admin'] } });
  assert.equal(r.status, 500);
  assert.equal(r.body.error, 'not_applied');
  assert.deepEqual(cognito.groupsOf('u3-name'), ['observers']);
  // Added roles are removed before removed ones are added back: less access first.
  const undo = cognito.calls.slice(-3);
  assert.deepEqual(undo, ['AdminRemoveUserFromGroupCommand', 'AdminRemoveUserFromGroupCommand', 'AdminAddUserToGroupCommand']);
  assert.equal(tokensValidAfter('u3'), undefined);
  assertNoChange();
});

test('PUT users/{sub}/roles: a partial Cognito failure whose audit write fails is undone too', async () => {
  cognito.groups.set('researchers', { description: 'Research', members: [] });
  cognito.failGroup = { command: 'AdminAddUserToGroupCommand', group: 'researchers', error: 'TooManyRequestsException' };
  failAuditedWrites(3);
  const r = await call('PUT /api/admin/users/{sub}/roles', { path: { sub: 'u3' }, body: { roles: ['empty', 'researchers'] } });
  assert.equal(r.status, 500);
  assert.equal(r.body.error, 'not_applied');
  assert.deepEqual(cognito.groupsOf('u3-name'), ['observers']);
  assertNoChange();
});

test('PUT users/{sub}/roles: if the undo fails, every step is still tried, then logged and reported (partially_applied)', async () => {
  failAuditedWrites(3, () => {
    cognito.fail.AdminAddUserToGroupCommand = 'TooManyRequestsException';
  });
  const r = await call('PUT /api/admin/users/{sub}/roles', { path: { sub: 'u3' }, body: { roles: ['empty'] } });
  assert.equal(r.status, 500);
  assert.equal(r.body.error, 'partially_applied');
  assert.match(String(r.body.message), /roles of user u3 back to: observers/);
  // "empty" was removed again; adding "observers" back failed.
  assert.deepEqual(cognito.groupsOf('u3-name'), []);
  assertLoggedWithout('add back to observers', 'adam@example.test', 'u3-name');
  assertNoChange();
});

test('POST users/{sub}/signout: a pending entry that fails once is retried; one entry, completed', async () => {
  failAuditedWrites(1);
  const r = await call('POST /api/admin/users/{sub}/signout', { path: { sub: 'u4' } });
  assert.equal(r.status, 200);
  assert.equal(table.audit().length, 1);
  assert.equal(table.audit()[0].status, 'done');
  assert.deepEqual(waits, [500]);
});

test('POST users/{sub}/signout: if the pending entry cannot be written, nobody is signed out (not_applied)', async () => {
  failAuditedWrites(3);
  const r = await call('POST /api/admin/users/{sub}/signout', { path: { sub: 'u4' } });
  assert.equal(r.status, 500);
  assert.equal(r.body.error, 'not_applied');
  assert.ok(!cognito.calls.includes('AdminUserGlobalSignOutCommand'));
  assert.equal(cognito.users.get('google_u4')!.signedOut, undefined);
  assert.deepEqual(sessionsDeleted, []);
  assert.deepEqual(waits, RETRIES);
  assertNoChange();
});

test('POST users/{sub}/signout: if completing the entry fails, the sign-out stays recorded as pending (partially_applied)', async () => {
  const real = table.send.bind(table);
  let transactions = 0;
  table.send = async (cmd: unknown) => {
    if (cmd instanceof TransactWriteCommand && ++transactions > 1) throw awsError('ProvisionedThroughputExceededException');
    return real(cmd);
  };
  const r = await call('POST /api/admin/users/{sub}/signout', { path: { sub: 'u4' } });
  assert.equal(r.status, 500);
  assert.equal(r.body.error, 'partially_applied');
  assert.match(String(r.body.message), /Sign out user u4 again/);
  assert.equal(cognito.users.get('google_u4')!.signedOut, true);
  const [entry] = table.audit();
  assert.equal(table.audit().length, 1);
  assert.equal(entry.status, 'pending');
  assert.equal(entry.action, 'user.signout');
  assertLoggedWithout('still pending', 'bea@example.test', 'google_u4');
});


// ------------------------------------------------------------ provider groups (T-042)

const FB = 'pool_Facebook';

test('GET roles leaves out Cognito provider groups', async () => {
  cognito.groups.set(FB, { description: 'Facebook', members: ['u3-name'] });
  cognito.groups.set('pool_Google', { description: 'Google', members: [] });
  const r = await call('GET /api/admin/roles');
  assert.equal(r.status, 200);
  assert.deepEqual((r.body.roles as { name: string }[]).map((x) => x.name), ['admin', 'empty', 'observers']);
});

test('GET users/{sub} returns provider groups separately from roles', async () => {
  cognito.groups.set(FB, { description: 'Facebook', members: ['u3-name'] });
  const r = await call('GET /api/admin/users/{sub}', { path: { sub: 'u3' } });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.roles, ['observers']);
  assert.deepEqual(r.body.providerGroups, [FB]);
});

test('PUT users/{sub}/roles never removes a provider group, and leaves it out of the audit', async () => {
  cognito.groups.set(FB, { description: 'Facebook', members: ['u3-name'] });
  cognito.groups.set('researchers', { description: 'Research', members: [] });
  // Omitting the provider group (as a UI that does not show it would) must not drop it.
  const r = await call('PUT /api/admin/users/{sub}/roles', { path: { sub: 'u3' }, body: { roles: ['researchers'] } });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { sub: 'u3', roles: ['researchers'] });
  assert.deepEqual(cognito.groupsOf('u3-name'), [FB, 'researchers']);
  assert.ok(!cognito.calls.some((c, i) => c === 'AdminRemoveUserFromGroupCommand' && cognito.inputs[i].GroupName === FB));
  const entry = lastAudit();
  assert.deepEqual(entry.before, { roles: ['observers'] });
  assert.deepEqual(entry.after, { roles: ['researchers'] });
});

test('PUT users/{sub}/roles ignores a provider group the user already has, and refuses adding one', async () => {
  cognito.groups.set(FB, { description: 'Facebook', members: ['u3-name'] });
  cognito.groups.set('pool_Google', { description: 'Google', members: [] });
  const same = await call('PUT /api/admin/users/{sub}/roles', { path: { sub: 'u3' }, body: { roles: ['observers', FB] } });
  assert.equal(same.status, 200);
  assert.deepEqual(same.body, { sub: 'u3', roles: ['observers'] });
  const add = await call('PUT /api/admin/users/{sub}/roles', { path: { sub: 'u3' }, body: { roles: ['observers', 'pool_Google'] } });
  assert.equal(add.status, 400);
  assert.equal(add.body.error, 'provider_group');
  assert.deepEqual(cognito.groupsOf('u3-name'), ['observers', FB]);
});

test('role create, describe, delete and permissions refuse provider-group names', async () => {
  cognito.groups.set(FB, { description: 'Facebook', members: [] });
  const before = cognito.calls.length;
  const results = [
    await call('POST /api/admin/roles', { body: { name: 'pool_Apple', description: 'x' } }),
    await call('PATCH /api/admin/roles/{role}', { path: { role: FB }, body: { description: 'x' } }),
    await call('DELETE /api/admin/roles/{role}', { path: { role: FB } }),
    await call('PUT /api/admin/roles/{role}/permissions', { path: { role: FB }, body: { grant: [] } }),
  ];
  for (const r of results) {
    assert.equal(r.status, 400);
    assert.equal(r.body.error, 'provider_group');
  }
  assert.equal(cognito.calls.length, before);
  assert.ok(cognito.groups.has(FB));
  assert.equal(cognito.groups.has('pool_Apple'), false);
});


// ------------------------------------------------------------ social-only accounts can't be admins (T-047)

const SOCIAL_MESSAGE = "bea@example.test signs in with Google only and can't set up two-factor authentication, which admin requires.";

test('PUT users/{sub}/roles refuses the admin role for a social-only user', async () => {
  const r = await call('PUT /api/admin/users/{sub}/roles', { path: { sub: 'u4' }, body: { roles: ['admin'] } });
  assert.equal(r.status, 409);
  assert.equal(r.body.error, 'social_only_admin');
  assert.equal(r.body.message, SOCIAL_MESSAGE);
  assert.deepEqual(cognito.groupsOf('google_u4'), []);
  assertNoChange();
});

test('PUT users/{sub}/roles refuses a role whose grants include admin, naming the provider group', async () => {
  cognito.groups.set('pool_Facebook', { description: 'Facebook', members: ['google_u4'] });
  cognito.groups.set('ops', { description: 'Operations', members: [] });
  table.put({ pk: 'ROLE#ops', sk: 'PERM#admin' });
  const r = await call('PUT /api/admin/users/{sub}/roles', { path: { sub: 'u4' }, body: { roles: ['ops'] } });
  assert.equal(r.status, 409);
  assert.equal(r.body.error, 'social_only_admin');
  assert.match(String(r.body.message), /signs in with Facebook only/);
  assert.deepEqual(cognito.groupsOf('google_u4'), ['pool_Facebook']);
  assertNoChange();
});

test('PUT users/{sub}/roles still allows a social-only user a role without admin, and a password user admin', async () => {
  const ok = await call('PUT /api/admin/users/{sub}/roles', { path: { sub: 'u4' }, body: { roles: ['observers'] } });
  assert.equal(ok.status, 200);
  const admin = await call('PUT /api/admin/users/{sub}/roles', { path: { sub: 'u2' }, body: { roles: ['admin'] } });
  assert.equal(admin.status, 200);
});

test('PUT users/{sub}/permissions refuses a direct admin grant for a social-only user, but not other grants', async () => {
  const r = await call('PUT /api/admin/users/{sub}/permissions', { path: { sub: 'u4' }, body: { permissions: ['admin'] } });
  assert.equal(r.status, 409);
  assert.equal(r.body.error, 'social_only_admin');
  assert.equal(r.body.message, SOCIAL_MESSAGE);
  assertNoChange();
  const ok = await call('PUT /api/admin/users/{sub}/permissions', { path: { sub: 'u4' }, body: { permissions: ['observations:submit'] } });
  assert.equal(ok.status, 200);
});

test('PUT users/{sub}/permissions still allows a direct admin grant for a user who can enrol MFA', async () => {
  const r = await call('PUT /api/admin/users/{sub}/permissions', { path: { sub: 'u2' }, body: { permissions: ['admin', 'observations:submit'] } });
  assert.equal(r.status, 200);
});

test('PUT roles/{role}/permissions refuses adding admin to a role with social-only members, listing them by email', async () => {
  cognito.groups.get('observers')!.members.push('google_u4');
  const r = await call('PUT /api/admin/roles/{role}/permissions', { path: { role: 'observers' }, body: { permissions: ['admin', 'observations:submit'] } });
  assert.equal(r.status, 409);
  assert.equal(r.body.error, 'social_only_admin');
  assert.match(String(r.body.message), /bea@example\.test/);
  assert.doesNotMatch(String(r.body.message), /adam@example\.test/);
  assertNoChange();
});

test('PUT roles/{role}/permissions allows adding admin to a role whose members can all enrol MFA, and other grants to a social role', async () => {
  const ok = await call('PUT /api/admin/roles/{role}/permissions', { path: { role: 'observers' }, body: { permissions: ['admin', 'observations:submit'] } });
  assert.equal(ok.status, 200);
  cognito.groups.get('empty')!.members.push('google_u4');
  const other = await call('PUT /api/admin/roles/{role}/permissions', { path: { role: 'empty' }, body: { permissions: ['telescopes:manage'] } });
  assert.equal(other.status, 200);
});

// ------------------------------------------------------------ default grants and role exclusions (T-055)

/** The observer permission, as authz-bootstrap seeds it (with no uses yet). */
function seedObserver() {
  table.put({ pk: 'PERM#observer', sk: 'META', description: 'Observer', createdAt: '2026-12-04T00:00:00.000Z', uses: 0 });
}

test('PUT defaults grants permissions to everyone signed in, counted, with an audit entry and a version bump', async () => {
  seedObserver();
  const r = await call('PUT /api/admin/defaults', { body: { permissions: ['observer'] } });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { permissions: ['observer'] });
  const item = table.find('DEFAULTS', 'PERM#observer');
  assert.ok(item);
  // No sub on the item (the audit entry records who): nothing for erasure to rewrite there.
  assert.equal(item.grantedBy, undefined);
  assert.equal(uses('observer'), 1);
  const entry = lastAudit();
  assert.equal(entry.action, 'defaults.set');
  assert.equal(entry.target, 'DEFAULTS');
  assert.deepEqual(entry.before, { permissions: [] });
  assert.deepEqual(entry.after, { permissions: ['observer'] });

  const roles = await call('GET /api/admin/roles');
  assert.deepEqual(roles.body.everyone, { permissions: ['observer'] });

  // Removing it counts the use down.
  const off = await call('PUT /api/admin/defaults', { body: { permissions: [] } });
  assert.equal(off.status, 200);
  assert.equal(table.find('DEFAULTS', 'PERM#observer'), undefined);
  assert.equal(uses('observer'), 0);
});

test('PUT defaults refuses admin and authenticated, unknown and invalid names, and writes nothing', async () => {
  for (const name of ['admin', 'authenticated']) {
    const r = await call('PUT /api/admin/defaults', { body: { permissions: [name] } });
    assert.equal(r.status, 400, name);
    assert.equal(r.body.error, 'reserved_permission');
  }
  const unknown = await call('PUT /api/admin/defaults', { body: { permissions: ['ghost'] } });
  assert.equal(unknown.status, 400);
  assert.equal(unknown.body.error, 'unknown_permission');
  const invalid = await call('PUT /api/admin/defaults', { body: { permissions: 'observer' } });
  assert.equal(invalid.status, 400);
  assertNoChange();
});

test('PUT defaults with no change writes nothing', async () => {
  const r = await call('PUT /api/admin/defaults', { body: { permissions: [] } });
  assert.equal(r.status, 200);
  assertNoChange();
});

test('PUT roles/{role}/exclusions sets exclusions, counted and audited; GET roles lists them', async () => {
  seedObserver();
  const r = await call('PUT /api/admin/roles/{role}/exclusions', { path: { role: 'admin' }, body: { permissions: ['observer', 'telescopes:manage'] } });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { name: 'admin', exclusions: ['observer', 'telescopes:manage'] });
  assert.equal(table.find('ROLE#admin', 'EXCL#observer')?.createdBy, ADMIN_SUB);
  assert.equal(uses('observer'), 1);
  assert.equal(uses('telescopes:manage'), 1);
  const entry = lastAudit();
  assert.equal(entry.action, 'role.exclusions.set');
  assert.equal(entry.target, 'ROLE#admin');
  assert.deepEqual(entry.after, { exclusions: ['observer', 'telescopes:manage'] });
  // An exclusion is not a grant.
  const roles = await call('GET /api/admin/roles');
  const admin = roles.body.roles.find((x: { name: string }) => x.name === 'admin');
  assert.deepEqual(admin.permissions, ['admin']);
  assert.deepEqual(admin.exclusions, ['observer', 'telescopes:manage']);

  const less = await call('PUT /api/admin/roles/{role}/exclusions', { path: { role: 'admin' }, body: { permissions: ['observer'] } });
  assert.equal(less.status, 200);
  assert.equal(table.find('ROLE#admin', 'EXCL#telescopes:manage'), undefined);
  assert.equal(uses('telescopes:manage'), 0);
});

test('PUT roles/{role}/exclusions refuses admin and authenticated, unknown permissions, roles and provider groups', async () => {
  for (const name of ['admin', 'authenticated']) {
    const r = await call('PUT /api/admin/roles/{role}/exclusions', { path: { role: 'observers' }, body: { permissions: [name] } });
    assert.equal(r.status, 400, name);
    assert.equal(r.body.error, 'reserved_permission');
  }
  const unknown = await call('PUT /api/admin/roles/{role}/exclusions', { path: { role: 'observers' }, body: { permissions: ['ghost'] } });
  assert.equal(unknown.body.error, 'unknown_permission');
  const noRole = await call('PUT /api/admin/roles/{role}/exclusions', { path: { role: 'nobody' }, body: { permissions: ['telescopes:manage'] } });
  assert.equal(noRole.status, 404);
  const provider = await call('PUT /api/admin/roles/{role}/exclusions', { path: { role: 'pool_Google' }, body: { permissions: ['telescopes:manage'] } });
  assert.equal(provider.body.error, 'provider_group');
  assertNoChange();
});

test('a role cannot both grant and exclude a permission, whichever is set second', async () => {
  const exclude = await call('PUT /api/admin/roles/{role}/exclusions', { path: { role: 'observers' }, body: { permissions: ['observations:submit'] } });
  assert.equal(exclude.status, 409);
  assert.equal(exclude.body.error, 'grant_exclude_conflict');
  assert.match(exclude.body.message, /already grants "observations:submit"/);
  assertNoChange();

  table.put({ pk: 'ROLE#observers', sk: 'EXCL#telescopes:manage' });
  const grant = await call('PUT /api/admin/roles/{role}/permissions', {
    path: { role: 'observers' },
    body: { permissions: ['observations:submit', 'telescopes:manage'] },
  });
  assert.equal(grant.status, 409);
  assert.equal(grant.body.error, 'grant_exclude_conflict');
  assert.match(grant.body.message, /already excludes "telescopes:manage"/);
  assertNoChange();
});

test('a grant committed after the exclusion was checked cancels the exclusion (and the reverse)', async () => {
  const real = table.send.bind(table);
  let race: (() => void) | undefined = () => putGrant('ROLE#empty', 'telescopes:manage');
  table.send = async (cmd: unknown) => {
    if (cmd instanceof TransactWriteCommand && race) {
      race();
      race = undefined;
    }
    return real(cmd);
  };
  const r = await call('PUT /api/admin/roles/{role}/exclusions', { path: { role: 'empty' }, body: { permissions: ['telescopes:manage'] } });
  assert.equal(r.status, 409);
  assert.equal(table.find('ROLE#empty', 'EXCL#telescopes:manage'), undefined);

  race = () => table.put({ pk: 'ROLE#empty', sk: 'EXCL#observations:submit' });
  const g = await call('PUT /api/admin/roles/{role}/permissions', { path: { role: 'empty' }, body: { permissions: ['observations:submit', 'telescopes:manage'] } });
  assert.equal(g.status, 409);
  assert.equal(table.find('ROLE#empty', 'PERM#observations:submit'), undefined);
});

test('retiring a permission is refused while it is a default or excluded, and lists those uses', async () => {
  seedObserver();
  await call('PUT /api/admin/defaults', { body: { permissions: ['observer'] } });
  await call('PUT /api/admin/roles/{role}/exclusions', { path: { role: 'admin' }, body: { permissions: ['observer'] } });
  assert.equal(uses('observer'), 2);
  const r = await call('DELETE /api/admin/permissions/{name}', { path: { name: 'observer' } });
  assert.equal(r.status, 409);
  assert.equal(r.body.error, 'in_use');
  assert.equal(r.body.count, 2);
  assert.deepEqual(r.body.uses, { roles: [], users: [], routes: [], everyone: true, excludedBy: ['admin'] });
  const list = await call('GET /api/admin/permissions');
  const observer = list.body.permissions.find((p: { name: string }) => p.name === 'observer');
  assert.deepEqual(observer.usage, { roles: 0, users: 0, routes: 0, everyone: true, exclusions: 1 });

  // Removed again, it can be retired.
  await call('PUT /api/admin/defaults', { body: { permissions: [] } });
  await call('PUT /api/admin/roles/{role}/exclusions', { path: { role: 'admin' }, body: { permissions: [] } });
  assert.equal(uses('observer'), 0);
  assert.equal((await call('DELETE /api/admin/permissions/{name}', { path: { name: 'observer' } })).status, 200);
});

test('deleting a role removes its exclusions too, and counts them down', async () => {
  table.put({ pk: 'ROLE#empty', sk: 'EXCL#telescopes:manage' });
  table.find('PERM#telescopes:manage', 'META')!.uses = 1;
  const r = await call('DELETE /api/admin/roles/{role}', { path: { role: 'empty' } });
  assert.equal(r.status, 200);
  assert.equal(table.find('ROLE#empty', 'EXCL#telescopes:manage'), undefined);
  assert.equal(uses('telescopes:manage'), 0);
  assert.deepEqual(lastAudit().before, { description: 'Nobody yet', permissions: [], exclusions: ['telescopes:manage'] });
});

test('GET users/{sub} marks excluded permissions with the excluding role, and applies defaults', async () => {
  seedObserver();
  table.put({ pk: 'DEFAULTS', sk: 'PERM#observer' });
  table.put({ pk: 'ROLE#admin', sk: 'EXCL#observer' });
  table.put({ pk: 'ROLE#admin', sk: 'EXCL#observations:submit' });
  table.put({ pk: `USER#${ADMIN_SUB}`, sk: 'PERM#observations:submit' });

  const admin = await call('GET /api/admin/users/{sub}', { path: { sub: ADMIN_SUB } });
  assert.deepEqual(admin.body.effectivePermissions, ['admin', 'authenticated']);
  const byName = Object.fromEntries(admin.body.permissions.map((p: { name: string }) => [p.name, p]));
  assert.deepEqual(byName.observer, { name: 'observer', sources: [{ kind: 'default' }], excludedBy: ['admin'] });
  // An exclusion beats a direct grant.
  assert.deepEqual(byName['observations:submit'], { name: 'observations:submit', sources: [{ kind: 'direct' }], excludedBy: ['admin'] });

  const user = await call('GET /api/admin/users/{sub}', { path: { sub: 'u3' } });
  assert.deepEqual(user.body.effectivePermissions, ['authenticated', 'observations:submit', 'observer']);
});
