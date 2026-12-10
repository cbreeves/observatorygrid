import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GetCommand, QueryCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import {
  AuthzError,
  AuthzStore,
  checkPermissionName,
  type DocClient,
  effectivePermissions,
  explainPermissions,
  isAllowed,
  isValidPermissionName,
  type TransactItem,
} from '../src/lib/authz.ts';

// ------------------------------------------------------------ a stubbed table

type Item = Record<string, unknown>;

// An in-memory stand-in for the DocumentClient: answers the Get, Query
// (base table and by-perm) and TransactWrite calls authz.ts makes. No AWS.
class FakeTable {
  items: Item[] = [];
  calls: { name: string; input: Record<string, unknown> }[] = [];
  failNext = 0;
  failQueries = false;
  pageSize = 2;

  get client(): DocClient {
    return { send: (cmd: unknown) => this.send(cmd) } as unknown as DocClient;
  }

  put(item: Item) {
    this.items = this.items.filter((i) => !(i.pk === item.pk && i.sk === item.sk));
    this.items.push(item);
  }

  setVersion(version: number) {
    this.put({ pk: 'CONFIG', sk: 'VERSION', version });
  }

  count(name: string) {
    return this.calls.filter((c) => c.name === name).length;
  }

  async send(cmd: unknown): Promise<unknown> {
    const { input } = cmd as { input: Record<string, unknown> };
    const name = (cmd as object).constructor.name;
    this.calls.push({ name, input });
    if (this.failNext > 0) {
      this.failNext--;
      throw new Error('ProvisionedThroughputExceededException');
    }
    if (cmd instanceof GetCommand) {
      const key = input.Key as Item;
      return { Item: this.items.find((i) => i.pk === key.pk && i.sk === key.sk) };
    }
    if (cmd instanceof QueryCommand) {
      if (this.failQueries) throw new Error('throttled');
      const values = input.ExpressionAttributeValues as Record<string, string>;
      let matches: Item[];
      if (input.IndexName === 'by-perm') {
        assert.match(String(input.KeyConditionExpression), /^sk = :\w+ AND begins_with\(pk, :\w+\)$/);
        const [hash, prefix] = Object.values(values);
        matches = this.items.filter((i) => i.sk === hash && String(i.pk).startsWith(prefix));
      } else {
        assert.equal(input.IndexName, undefined);
        const m = /^pk = :pk(?: AND begins_with\(sk, (:\w+)\))?$/.exec(String(input.KeyConditionExpression));
        assert.ok(m, `unexpected condition ${input.KeyConditionExpression}`);
        matches = this.items.filter((i) => i.pk === values[':pk'] && (!m[1] || String(i.sk).startsWith(values[m[1]])));
      }
      // Paginate, so the callers' LastEvaluatedKey loops are exercised.
      const start = (input.ExclusiveStartKey as { i: number } | undefined)?.i ?? 0;
      const page = matches.slice(start, start + this.pageSize);
      const more = start + this.pageSize < matches.length;
      return { Items: page, LastEvaluatedKey: more ? { i: start + this.pageSize } : undefined };
    }
    if (cmd instanceof TransactWriteCommand) return {};
    throw new Error(`unexpected command ${name}`);
  }
}

function seed(t: FakeTable) {
  t.setVersion(1);
  t.put({ pk: 'PERM#admin', sk: 'META' });
  t.put({ pk: 'PERM#observations:submit', sk: 'META' });
  t.put({ pk: 'PERM#telescopes:manage', sk: 'META' });
  t.put({ pk: 'ROLE#admin', sk: 'PERM#admin' });
  t.put({ pk: 'ROLE#observers', sk: 'PERM#observations:submit' });
  t.put({ pk: 'ROLE#owners', sk: 'PERM#observations:submit' });
  t.put({ pk: 'ROLE#owners', sk: 'PERM#telescopes:manage' });
  t.put({ pk: 'ROUTE#GET /api/profile', sk: 'META', permissions: new Set(['authenticated']) });
  t.put({ pk: 'ROUTE#POST /api/observations', sk: 'META', permissions: new Set(['observations:submit']) });
  t.put({ pk: 'ROUTE#GET /api/admin/roles', sk: 'META', permissions: new Set(['admin']) });
  // Items the loaders must not pick up.
  t.put({ pk: 'USER#u1', sk: 'META', tokensValidAfter: 100 });
  t.put({ pk: 'USER#u1', sk: 'PERM#telescopes:manage' });
  t.put({ pk: 'AUDIT#2026-12', sk: '2026-12-01T00:00:00.000Z#x', actorSub: 'u1' });
}

function makeStore(t: FakeTable, now: { ms: number }, errors: unknown[] = []) {
  return new AuthzStore({
    db: t.client,
    table: 'authz',
    clock: () => now.ms,
    logError: (_m, err) => errors.push(err),
  });
}

// ------------------------------------------------------------ validation

test('permission names: format and length', () => {
  for (const ok of ['admin', 'observations:submit', 'telescopes:manage', 'a', 'a-b:c-d', 'x1:y2', 'a'.repeat(64)]) {
    assert.ok(isValidPermissionName(ok), ok);
  }
  for (const bad of ['', 'Admin', '1abc', '-a', 'a:', ':a', 'a:b:c', 'a b', 'a_b', 'a:B', 'a:1b', 'a'.repeat(65), 'é', undefined, 42]) {
    assert.ok(!isValidPermissionName(bad), String(bad));
  }
});

test('permission names: reserved names by use', () => {
  assert.equal(checkPermissionName('observations:submit', 'create'), 'observations:submit');
  for (const use of ['create', 'delete'] as const) {
    assert.throws(() => checkPermissionName('admin', use), (e: unknown) => e instanceof AuthzError && e.code === 'reserved_permission');
    assert.throws(() => checkPermissionName('authenticated', use), /reserved/);
  }
  assert.throws(() => checkPermissionName('authenticated', 'grant'), /cannot be granted/);
  assert.equal(checkPermissionName('admin', 'grant'), 'admin');
  assert.equal(checkPermissionName('authenticated', 'require'), 'authenticated');
  assert.equal(checkPermissionName('admin', 'require'), 'admin');
  assert.throws(() => checkPermissionName('Bad Name', 'require'), (e: unknown) => e instanceof AuthzError && e.code === 'invalid_permission');
});

// ------------------------------------------------------------ evaluation

const roles = new Map([
  ['admin', new Set(['admin'])],
  ['observers', new Set(['observations:submit'])],
  ['owners', new Set(['observations:submit', 'telescopes:manage'])],
]);

test('effective permissions: authenticated, direct grants and role grants', () => {
  assert.deepEqual([...effectivePermissions([], [], roles)], ['authenticated']);
  assert.deepEqual(
    [...effectivePermissions(['reports:read'], ['owners', 'unknown-group'], roles)].sort(),
    ['authenticated', 'observations:submit', 'reports:read', 'telescopes:manage'],
  );
});

test('fail closed: a route with no requirement is denied to everyone', () => {
  const everything = effectivePermissions(['reports:read'], ['admin', 'owners'], roles);
  assert.equal(isAllowed('GET /api/unmapped', undefined, everything), false);
  assert.equal(isAllowed('GET /api/unmapped', [], everything), false);
  assert.equal(isAllowed('GET /api/admin/roles', undefined, everything), false);
});

test('authenticated: any signed-in user', () => {
  assert.equal(isAllowed('GET /api/profile', ['authenticated'], effectivePermissions([], [], roles)), true);
});

test('every listed permission is required', () => {
  const required = ['observations:submit', 'telescopes:manage'];
  assert.equal(isAllowed('POST /api/telescopes', required, effectivePermissions([], ['observers'], roles)), false);
  assert.equal(isAllowed('POST /api/telescopes', required, effectivePermissions(['telescopes:manage'], ['observers'], roles)), true);
  assert.equal(isAllowed('POST /api/telescopes', required, effectivePermissions([], ['owners'], roles)), true);
});

test('admin floor: a mapping cannot remove admin from /api/admin/*', () => {
  const user = effectivePermissions([], [], roles);
  const admin = effectivePermissions([], ['admin'], roles);
  assert.equal(isAllowed('GET /api/admin/roles', ['authenticated'], user), false);
  assert.equal(isAllowed('DELETE /api/admin/users/{sub}', ['authenticated'], user), false);
  assert.equal(isAllowed('GET /api/admin', ['authenticated'], user), false);
  assert.equal(isAllowed('GET /api/admin/roles', ['authenticated'], admin), true);
  // The table can add to the floor, not replace it.
  assert.equal(isAllowed('GET /api/admin/audit', ['audit:read'], effectivePermissions(['audit:read'], [], roles)), false);
  assert.equal(isAllowed('GET /api/admin/audit', ['audit:read'], admin), false);
  assert.equal(isAllowed('GET /api/admin/audit', ['audit:read'], effectivePermissions(['audit:read'], ['admin'], roles)), true);
  // Only the /api/admin path, not look-alikes.
  assert.equal(isAllowed('GET /api/administrators', ['authenticated'], user), true);
  assert.equal(isAllowed('GET /api/profile/api/admin/x', ['authenticated'], user), true);
});

// ------------------------------------------------------------ defaults and exclusions (T-055)

const rules = {
  defaults: ['observer'],
  exclusions: new Map([['admin', new Set(['observer', 'researcher'])]]),
};
const withResearcher = new Map([...roles, ['researcher', new Set(['researcher'])], ['admin', new Set(['admin', 'observer'])]]);

test('defaults: every signed-in user holds the default grants', () => {
  assert.deepEqual([...effectivePermissions([], [], roles, rules)].sort(), ['authenticated', 'observer']);
  assert.deepEqual([...effectivePermissions([], ['owners'], roles, rules)].sort(), [
    'authenticated',
    'observations:submit',
    'observer',
    'telescopes:manage',
  ]);
  // Without rules, as before.
  assert.deepEqual([...effectivePermissions([], [], roles)], ['authenticated']);
});

test('exclusions beat a default, a role grant and a direct grant', () => {
  // Default only.
  assert.equal(effectivePermissions([], ['admin'], withResearcher, rules).has('observer'), false);
  // A role grant (admin itself grants observer here) and a direct grant too.
  assert.equal(effectivePermissions(['observer', 'researcher'], ['admin', 'researcher'], withResearcher, rules).has('observer'), false);
  assert.equal(effectivePermissions(['researcher'], ['admin'], withResearcher, rules).has('researcher'), false);
  assert.equal(effectivePermissions([], ['admin', 'researcher'], withResearcher, rules).has('researcher'), false);
  // Everything else the admin holds stays.
  assert.deepEqual([...effectivePermissions(['observer'], ['admin'], withResearcher, rules)].sort(), ['admin', 'authenticated']);
  // Leaving the excluding role restores what it excluded.
  assert.deepEqual([...effectivePermissions([], ['researcher'], withResearcher, rules)].sort(), ['authenticated', 'observer', 'researcher']);
});

test('exclusions apply only to members of the excluding role', () => {
  const r = { exclusions: new Map([['observers', new Set(['telescopes:manage'])]]) };
  assert.equal(effectivePermissions(['telescopes:manage'], [], roles, r).has('telescopes:manage'), true);
  assert.equal(effectivePermissions(['telescopes:manage'], ['observers'], roles, r).has('telescopes:manage'), false);
});

test('reserved names are never default-granted or excluded, whatever the data says', () => {
  const stray = {
    defaults: ['admin', 'authenticated'],
    exclusions: new Map([['admin', new Set(['admin', 'authenticated'])]]),
  };
  assert.deepEqual([...effectivePermissions([], [], roles, stray)], ['authenticated']);
  const admin = effectivePermissions([], ['admin'], roles, stray);
  assert.equal(admin.has('admin'), true);
  assert.equal(admin.has('authenticated'), true);
});

test('explainPermissions: the sources of each permission and the roles that exclude it', () => {
  const explained = explainPermissions(['observer', 'reports:read'], ['admin', 'researcher'], withResearcher, rules);
  assert.deepEqual(explained, [
    { name: 'admin', sources: [{ kind: 'role', role: 'admin' }], excludedBy: [] },
    { name: 'authenticated', sources: [{ kind: 'implicit' }], excludedBy: [] },
    {
      name: 'observer',
      sources: [{ kind: 'default' }, { kind: 'direct' }, { kind: 'role', role: 'admin' }],
      excludedBy: ['admin'],
    },
    { name: 'reports:read', sources: [{ kind: 'direct' }], excludedBy: [] },
    { name: 'researcher', sources: [{ kind: 'role', role: 'researcher' }], excludedBy: ['admin'] },
  ]);
});

test('permission names: neither reserved name can be a default or an exclusion', () => {
  for (const use of ['default', 'exclude'] as const) {
    for (const name of ['admin', 'authenticated']) {
      assert.throws(() => checkPermissionName(name, use), (e: unknown) => e instanceof AuthzError && e.code === 'reserved_permission');
    }
    assert.equal(checkPermissionName('observer', use), 'observer');
    assert.throws(() => checkPermissionName('Bad', use), (e: unknown) => e instanceof AuthzError && e.code === 'invalid_permission');
  }
});

// ------------------------------------------------------------ cache

test('cache: loads routes and role grants, then the decision uses them', async () => {
  const t = new FakeTable();
  seed(t);
  const store = makeStore(t, { ms: 0 });
  const snap = await store.snapshot();
  assert.ok(snap);
  assert.equal(snap.version, 1);
  assert.deepEqual([...snap.routes.keys()].sort(), ['GET /api/admin/roles', 'GET /api/profile', 'POST /api/observations']);
  assert.deepEqual(snap.routes.get('POST /api/observations'), ['observations:submit']);
  assert.deepEqual([...snap.roleGrants.keys()].sort(), ['admin', 'observers', 'owners']);
  assert.deepEqual([...(snap.roleGrants.get('owners') ?? [])].sort(), ['observations:submit', 'telescopes:manage']);
  assert.equal(await store.authorize('POST /api/observations', [], ['observers']), true);
  assert.equal(await store.authorize('POST /api/observations', [], []), false);
  assert.equal(await store.authorize('GET /api/unmapped', [], ['admin']), false);
});

test('cache: loads default grants and role exclusions, and a change reaches the next check', async () => {
  const t = new FakeTable();
  seed(t);
  t.put({ pk: 'PERM#observer', sk: 'META' });
  t.put({ pk: 'DEFAULTS', sk: 'PERM#observer' });
  t.put({ pk: 'ROLE#admin', sk: 'EXCL#observer' });
  t.put({ pk: 'ROUTE#GET /api/equipment', sk: 'META', permissions: new Set(['observer']) });
  const now = { ms: 0 };
  const store = makeStore(t, now);
  const snap = await store.snapshot();
  assert.deepEqual([...(snap?.defaults ?? [])], ['observer']);
  assert.deepEqual([...(snap?.exclusions.get('admin') ?? [])], ['observer']);
  // The exclusion is not a grant.
  assert.equal(snap?.roleGrants.get('admin')?.has('observer'), false);
  // The defaults query reads its partition strongly consistently.
  const q = t.calls.find((c) => c.name === 'QueryCommand' && (c.input.ExpressionAttributeValues as Item)[':pk'] === 'DEFAULTS');
  assert.equal(q?.input.ConsistentRead, true);
  assert.equal(await store.authorize('GET /api/equipment', [], []), true);
  assert.equal(await store.authorize('GET /api/equipment', [], ['observers']), true);
  assert.equal(await store.authorize('GET /api/equipment', ['observer'], ['admin']), false);

  // Removing the exclusion and the default, with a version bump: picked up at the next check.
  t.items = t.items.filter((i) => !(i.pk === 'ROLE#admin' && i.sk === 'EXCL#observer'));
  t.items = t.items.filter((i) => i.pk !== 'DEFAULTS');
  t.setVersion(2);
  now.ms += 10_000;
  assert.equal(await store.authorize('GET /api/equipment', [], []), false);
  assert.equal(await store.authorize('GET /api/equipment', ['observer'], ['admin']), true);
});

test('cache: checks the version at most every 10 s and reloads only when it changed', async () => {
  const t = new FakeTable();
  seed(t);
  const now = { ms: 1_000 };
  const store = makeStore(t, now);
  await store.snapshot();
  const loads = () => t.count('QueryCommand');
  const afterFirst = loads();
  assert.ok(afterFirst > 0);
  assert.equal(t.count('GetCommand'), 1);

  // Within 10 s: no reads at all.
  now.ms += 9_999;
  await store.snapshot();
  assert.equal(t.count('GetCommand'), 1);

  // After 10 s with the same version: one version read, no reload.
  now.ms += 1;
  await store.snapshot();
  assert.equal(t.count('GetCommand'), 2);
  assert.equal(loads(), afterFirst);

  // A change bumps the version: reloaded at the next check, not before.
  t.put({ pk: 'ROUTE#GET /api/telescopes', sk: 'META', permissions: new Set(['authenticated']) });
  t.setVersion(2);
  now.ms += 5_000;
  assert.equal((await store.snapshot())?.routes.has('GET /api/telescopes'), false);
  now.ms += 5_000;
  const snap = await store.snapshot();
  assert.equal(snap?.version, 2);
  assert.equal(snap?.routes.has('GET /api/telescopes'), true);
  assert.ok(loads() > afterFirst);

  // One confirming reload after a change (the by-perm index is eventually
  // consistent), then none while the version stays put.
  now.ms += 10_000;
  await store.snapshot();
  const settled = loads();
  for (let i = 0; i < 3; i++) {
    now.ms += 10_000;
    await store.snapshot();
  }
  assert.equal(loads(), settled);
  assert.equal(t.count('GetCommand'), 7);
});

test('cache: concurrent callers share one refresh', async () => {
  const t = new FakeTable();
  seed(t);
  const store = makeStore(t, { ms: 0 });
  await Promise.all([store.snapshot(), store.snapshot(), store.snapshot()]);
  assert.equal(t.count('GetCommand'), 1);
});

test('cache: a failed reload keeps the last good data and logs the error', async () => {
  const t = new FakeTable();
  seed(t);
  const now = { ms: 0 };
  const errors: unknown[] = [];
  const store = makeStore(t, now, errors);
  const first = await store.snapshot();

  t.put({ pk: 'ROUTE#POST /api/observations', sk: 'META', permissions: new Set(['telescopes:manage']) });
  t.setVersion(2);
  now.ms += 10_000;
  // The version read succeeds, the reload's queries fail.
  t.failQueries = true;
  const kept = await store.snapshot();
  assert.equal(kept, first);
  assert.equal(kept?.version, 1);
  assert.equal(errors.length, 1);
  assert.equal(await store.authorize('POST /api/observations', [], ['observers']), true);

  // A failed version check keeps it too.
  t.failQueries = false;
  t.failNext = 1;
  now.ms += 10_000;
  assert.equal(await store.snapshot(), first);
  assert.equal(errors.length, 2);

  // Recovery: the next check reloads the new data.
  now.ms += 10_000;
  const snap = await store.snapshot();
  assert.equal(snap?.version, 2);
  assert.deepEqual(snap?.routes.get('POST /api/observations'), ['telescopes:manage']);
});

test('cache: with nothing loaded yet, it denies and retries on the next call', async () => {
  const t = new FakeTable();
  seed(t);
  const errors: unknown[] = [];
  const store = makeStore(t, { ms: 0 }, errors);
  t.failNext = 1;
  assert.equal(await store.snapshot(), undefined);
  assert.equal(errors.length, 1);
  t.failNext = 1;
  assert.equal(await store.authorize('GET /api/profile', [], []), false);
  // Recovers without waiting for the interval.
  assert.equal(await store.authorize('GET /api/profile', [], []), true);
});

test('cache: an empty table denies every route', async () => {
  const t = new FakeTable();
  const store = makeStore(t, { ms: 0 });
  const snap = await store.snapshot();
  assert.equal(snap?.version, 0);
  assert.equal(await store.authorize('GET /api/profile', [], ['admin']), false);
});

// ------------------------------------------------------------ user records

test('loadUser: direct grants and tokensValidAfter in one query', async () => {
  const t = new FakeTable();
  seed(t);
  t.put({ pk: 'USER#u1', sk: 'PERM#reports:read' });
  t.put({ pk: 'USER#u1', sk: 'PERM#observations:submit' });
  t.pageSize = 10;
  const store = makeStore(t, { ms: 0 });
  const user = await store.loadUser('u1');
  assert.equal(user.tokensValidAfter, 100);
  assert.deepEqual(user.permissions.sort(), ['observations:submit', 'reports:read', 'telescopes:manage']);
  assert.equal(t.count('QueryCommand'), 1);
  assert.equal(t.calls[0].input.ConsistentRead, true);

  assert.deepEqual(await store.loadUser('nobody'), { permissions: [] });
  await assert.rejects(store.loadUser(''), AuthzError);
});

// ------------------------------------------------------------ audited writes

test('writeWithAudit: the change, the audit entry and the version bump in one transaction', async () => {
  const t = new FakeTable();
  const store = makeStore(t, { ms: Date.parse('2026-12-09T10:11:12.345Z') });
  const change: TransactItem = { Put: { TableName: 'authz', Item: { pk: 'ROLE#observers', sk: 'PERM#reports:read' } } };
  const remove: TransactItem = { Delete: { TableName: 'authz', Key: { pk: 'ROLE#observers', sk: 'PERM#old' } } };
  await store.writeWithAudit([change, remove], {
    actorSub: 'admin-sub',
    action: 'role.permissions.set',
    target: 'ROLE#observers',
    before: ['old'],
    after: ['reports:read'],
  });
  assert.equal(t.calls.length, 1);
  assert.equal(t.calls[0].name, 'TransactWriteCommand');
  const items = t.calls[0].input.TransactItems as Record<string, Record<string, unknown>>[];
  assert.equal(items.length, 4);
  assert.equal(items[0], change);
  assert.equal(items[1], remove);

  const audit = items[2].Put;
  assert.equal(audit.TableName, 'authz');
  assert.equal(audit.ConditionExpression, 'attribute_not_exists(pk)');
  const entry = audit.Item as Record<string, unknown>;
  assert.equal(entry.pk, 'AUDIT#2026-12');
  assert.match(String(entry.sk), /^2026-12-09T10:11:12\.345Z#[0-9a-f-]{36}$/);
  assert.deepEqual(
    { ...entry, pk: undefined, sk: undefined },
    {
      pk: undefined,
      sk: undefined,
      at: '2026-12-09T10:11:12.345Z',
      actorSub: 'admin-sub',
      action: 'role.permissions.set',
      target: 'ROLE#observers',
      before: ['old'],
      after: ['reports:read'],
    },
  );
  // No targetSub when the target is not a user (the index is sparse).
  assert.ok(!('targetSub' in entry));

  const bump = items[3].Update;
  assert.deepEqual(bump.Key, { pk: 'CONFIG', sk: 'VERSION' });
  assert.equal(bump.UpdateExpression, 'ADD #v :one');
  assert.deepEqual(bump.ExpressionAttributeNames, { '#v': 'version' });
  assert.deepEqual(bump.ExpressionAttributeValues, { ':one': 1 });
});

test('writeWithAudit: user targets are recorded by sub; bad entries and oversize writes are refused', async () => {
  const t = new FakeTable();
  const store = makeStore(t, { ms: Date.parse('2027-01-01T00:00:00Z') });
  await store.writeWithAudit([], { actorSub: 'a', action: 'user.revoke', target: 'USER#b', targetSub: 'b' });
  const items = t.calls[0].input.TransactItems as Record<string, Record<string, Record<string, unknown>>>[];
  const entry = items[0].Put.Item;
  assert.equal(entry.pk, 'AUDIT#2027-01');
  assert.equal(entry.targetSub, 'b');
  assert.ok(!('before' in entry) && !('after' in entry));

  await assert.rejects(store.writeWithAudit([], { actorSub: '', action: 'x', target: 'y' }), AuthzError);
  await assert.rejects(store.writeWithAudit([], { actorSub: 'a', action: '', target: 'y' }), AuthzError);
  const many: TransactItem[] = Array.from({ length: 99 }, (_, i) => ({ Delete: { TableName: 'authz', Key: { pk: `P${i}`, sk: 'S' } } }));
  await assert.rejects(store.writeWithAudit(many, { actorSub: 'a', action: 'x', target: 'y' }), /At most 98/);
  assert.equal(t.calls.length, 1);
});

test('writeWithAudit: a failed transaction writes nothing and surfaces the error', async () => {
  const t = new FakeTable();
  const store = makeStore(t, { ms: 0 });
  t.failNext = 1;
  await assert.rejects(store.writeWithAudit([], { actorSub: 'a', action: 'x', target: 'y' }), /Throughput/);
  assert.equal(t.items.length, 0);
});

test('writeWithAudit: a pending entry is marked and its key returned; completeAudit completes it once', async () => {
  const t = new FakeTable();
  const now = { ms: Date.parse('2026-12-09T10:00:00.000Z') };
  const store = makeStore(t, now);
  const key = await store.writeWithAudit([], { actorSub: 'a', action: 'user.signout', target: 'USER#b', targetSub: 'b', pending: true });
  const put = (t.calls[0].input.TransactItems as Record<string, Record<string, Record<string, unknown>>>[])[0].Put.Item;
  assert.equal(put.status, 'pending');
  assert.deepEqual(key, { pk: put.pk, sk: put.sk });

  // Ordinary entries carry no status.
  await store.writeWithAudit([], { actorSub: 'a', action: 'user.revoke', target: 'USER#b' });
  const plain = (t.calls[1].input.TransactItems as Record<string, Record<string, Record<string, unknown>>>[])[0].Put.Item;
  assert.ok(!('status' in plain));

  now.ms += 1000;
  const change: TransactItem = { Update: { TableName: 'authz', Key: { pk: 'USER#b', sk: 'META' }, UpdateExpression: 'SET tokensValidAfter = :t', ExpressionAttributeValues: { ':t': 1 } } };
  await store.completeAudit(key, 'done', [change]);
  const items = t.calls[2].input.TransactItems as Record<string, Record<string, unknown>>[];
  assert.equal(items.length, 3);
  assert.equal(items[0], change);
  const complete = items[1].Update;
  assert.deepEqual(complete.Key, key);
  assert.equal(complete.ConditionExpression, '#s = :pending');
  assert.deepEqual(complete.ExpressionAttributeNames, { '#s': 'status' });
  assert.deepEqual(complete.ExpressionAttributeValues, { ':outcome': 'done', ':at': '2026-12-09T10:00:01.000Z', ':pending': 'pending' });
  assert.deepEqual((items[2].Update as Record<string, unknown>).Key, { pk: 'CONFIG', sk: 'VERSION' });

  // Marking it failed changes no data: no version bump.
  await store.completeAudit(key, 'failed');
  const failed = t.calls[3].input.TransactItems as Record<string, Record<string, Record<string, unknown>>>[];
  assert.equal(failed.length, 1);
  assert.equal(failed[0].Update.ExpressionAttributeValues[':outcome'], 'failed');
});

test('completeAudit: a failed transaction surfaces the error', async () => {
  const t = new FakeTable();
  const store = makeStore(t, { ms: 0 });
  t.failNext = 1;
  await assert.rejects(store.completeAudit({ pk: 'AUDIT#1970-01', sk: 'x' }, 'done'), /Throughput/);
});
