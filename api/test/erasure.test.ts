import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DeleteContactCommand } from '@aws-sdk/client-sesv2';
import { AdminDeleteUserCommand, AdminUserGlobalSignOutCommand } from '@aws-sdk/client-cognito-identity-provider';
import { DeleteCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import type { DocClient } from '../src/lib/authz.ts';
import { ERASERS, eraseUser, replaceSub, type ErasureDeps, type ErasureSubject } from '../src/lib/erasure.ts';

type Item = Record<string, unknown>;

const SUB = '0f1e2d3c-aaaa-4bbb-8ccc-111111111111';
const OTHER = '9a8b7c6d-dddd-4eee-8fff-222222222222';
const EMAIL = 'erased@example.test';
const OTHER_EMAIL = 'kept@example.test';
const USER: ErasureSubject = { sub: SUB, username: 'google_1234', email: EMAIL };

const TABLES = { auth: 'auth', profile: 'profile', authz: 'authz', applications: 'applications' };

function awsError(name: string): Error {
  const err = new Error(name);
  err.name = name;
  return err;
}

// ------------------------------------------------------------ fakes (no AWS)

/** A command and the store it went to; faults are injected by matching these. */
interface Call {
  store: 'db' | 'cognito' | 'ses';
  cmd: unknown;
}

/**
 * In-memory stores: the three DynamoDB tables (with the indexes erasure
 * queries), Cognito users and the SES contact list. `failOn` makes one
 * matching call throw, after `failAfter` matching calls have succeeded.
 */
class World {
  tables: Record<string, Item[]> = { auth: [], profile: [], authz: [], applications: [] };
  cognitoUsers = new Set<string>();
  signedOut: string[] = [];
  contacts = new Set<string>();
  calls: Call[] = [];
  pageSize = 2;
  failOn: ((c: Call) => boolean) | undefined;
  failAfter = 0;
  /** Runs before an UpdateCommand is applied (to simulate a concurrent writer). */
  beforeUpdate: ((input: Item) => void) | undefined;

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
    );
    this.cognitoUsers.add(USER.username).add('other');
    this.contacts.add(EMAIL).add(OTHER_EMAIL);
  }

  deps(overrides: Partial<ErasureDeps> = {}): ErasureDeps {
    let n = 0;
    return {
      cognito: { send: (cmd) => this.cognito(cmd) },
      ses: { send: (cmd) => this.ses(cmd) },
      db: { send: (cmd: unknown) => this.db(cmd) } as unknown as DocClient,
      userPoolId: 'pool',
      contactList: 'list',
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

  keyOf(table: string): string[] {
    return table === 'profile' ? ['sub'] : table === 'auth' ? ['pk'] : ['pk', 'sk'];
  }

  find(table: string, key: Item): Item | undefined {
    return this.tables[table].find((i) => this.keyOf(table).every((k) => i[k] === key[k]));
  }

  async db(cmd: unknown): Promise<unknown> {
    this.#record({ store: 'db', cmd });
    const input = (cmd as { input: Item }).input;
    const table = String(input.TableName);
    assert.ok(this.tables[table], `unknown table ${table}`);
    if (cmd instanceof QueryCommand) return this.query(table, input);
    if (cmd instanceof DeleteCommand) {
      const key = input.Key as Item;
      assert.deepEqual(Object.keys(key).sort(), this.keyOf(table).sort(), 'delete by the full key');
      this.tables[table] = this.tables[table].filter((i) => !this.keyOf(table).every((k) => i[k] === key[k]));
      return {};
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
      const expected: Record<string, string> = { 'auth/by-sub': 'sub', 'authz/audit-by-actor': 'actorSub', 'authz/audit-by-target': 'targetSub' };
      const attr = expected[`${table}/${index}`];
      assert.ok(attr, `unexpected index ${table}/${index}`);
      const m = /^(#?\w+) = (:\w+)$/.exec(expr);
      assert.ok(m && (names[m[1]] ?? m[1]) === attr, `unexpected ${index} condition ${expr}`);
      matches = this.tables[table].filter((i) => i[attr] !== undefined && i[attr] === values[m[2]]);
      order = (i) => String(i.sk ?? i.pk);
      // KEYS_ONLY projections: the table key and the index key.
      const keep = [...this.keyOf(table), attr];
      matches = matches.map((i) => Object.fromEntries(keep.filter((k) => k in i).map((k) => [k, i[k]])));
    } else {
      assert.ok(table === 'authz' || table === 'applications', `unexpected query on ${table}`);
      const m = /^pk = (:\w+)(?: AND sk = (:\w+))?$/.exec(expr);
      assert.ok(m, `unexpected condition ${expr}`);
      matches = this.tables[table].filter((i) => i.pk === values[m[1]] && (!m[2] || i.sk === values[m[2]]));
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
      } else if ((m = /^(#?\w+) = (:\w+)$/.exec(assignment))) {
        item[name(m[1])] = structuredClone(values[m[2]]);
      } else {
        throw new Error(`unexpected assignment ${assignment}`);
      }
    }
    return input.ReturnValues === 'ALL_NEW' ? { Attributes: { ...item } } : {};
  }

  auditEntries(): Item[] {
    return this.tables.authz.filter((i) => String(i.pk).startsWith('AUDIT#')).sort((a, b) => String(a.sk).localeCompare(String(b.sk)));
  }

  /** Everything the stores hold, as text (to check that no trace of a value is left anywhere). */
  dump(): string {
    return JSON.stringify({ tables: this.tables, cognito: [...this.cognitoUsers], contacts: [...this.contacts] });
  }
}

function audit(month: string, sk: string, fields: Item): Item {
  return { pk: `AUDIT#${month}`, sk, at: sk.slice(0, 24), ...fields };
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
  assert.deepEqual(other.authzUser.map((i) => i.sk), ['PERM#admin']);
  assert.deepEqual(other.applications.map((i) => i.id), ['app-2']);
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
    ['authz-user', 'audit-pseudonymize', 'email-contact', 'profile', 'researcher-applications', 'cognito-user', 'sessions'],
  );
  assert.ok(Object.isFrozen(ERASERS));

  // And eraseUser calls them in that order: the first call to each store.
  const w = new World();
  await eraseUser(USER, w.deps());
  const stage = (c: Call): string => {
    const input = (c.cmd as { input: Item }).input;
    if (c.store === 'ses') return 'email-contact';
    if (c.store === 'cognito') return 'cognito-user';
    if (input.TableName === 'profile') return 'profile';
    if (input.TableName === 'applications') return 'researcher-applications';
    if (input.TableName === 'auth') return input.IndexName === 'by-sub' || String((input.Key as Item | undefined)?.pk).startsWith('SESSION#') ? 'sessions' : 'audit-pseudonymize';
    const pk = String((input.Key as Item | undefined)?.pk ?? (input.ExpressionAttributeValues as Item)[':pk'] ?? '');
    return pk.startsWith('USER#') ? 'authz-user' : 'audit-pseudonymize';
  };
  const seen: string[] = [];
  for (const c of w.calls) if (seen.at(-1) !== stage(c)) seen.push(stage(c));
  assert.deepEqual(seen, ERASERS.map((e) => e.name));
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
  'audit-pseudonymize': { when: (c) => c.cmd instanceof UpdateCommand && c.cmd.input.TableName === 'authz', after: 1 },
  'email-contact': { when: (c) => c.store === 'ses' },
  profile: { when: (c) => c.cmd instanceof DeleteCommand && c.cmd.input.TableName === 'profile' },
  'researcher-applications': { when: (c) => c.cmd instanceof DeleteCommand && c.cmd.input.TableName === 'applications', after: 2 },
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
