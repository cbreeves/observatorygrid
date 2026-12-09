import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { APIGatewayRequestAuthorizerEventV2 } from 'aws-lambda';
import { GetCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { AuthzStore, type DocClient } from '../src/lib/authz.ts';
import { FLAG_NAMES } from '../src/lib/flags.ts';
import { type AccessClaims, type AuthorizerDeps, createHandler, readMfaEnabled } from '../src/handlers/authorizer.ts';
import { handler as profileHandler } from '../src/handlers/profile.ts';

// ------------------------------------------------------------ stubs (no AWS)

type Item = Record<string, unknown>;

// AuthzTable stand-in: the Get and Query calls AuthzStore makes.
class FakeAuthzTable {
  items: Item[] = [{ pk: 'CONFIG', sk: 'VERSION', version: 1 }];
  fail = false;

  get client(): DocClient {
    return { send: (cmd: unknown) => this.send(cmd) } as unknown as DocClient;
  }

  async send(cmd: unknown): Promise<unknown> {
    if (this.fail) throw Object.assign(new Error('throttled'), { name: 'ProvisionedThroughputExceededException' });
    const { input } = cmd as { input: Record<string, unknown> };
    if (cmd instanceof GetCommand) {
      const key = input.Key as Item;
      return { Item: this.items.find((i) => i.pk === key.pk && i.sk === key.sk) };
    }
    if (cmd instanceof QueryCommand) {
      const v = input.ExpressionAttributeValues as Record<string, string>;
      if (input.IndexName === 'by-perm') {
        const sk = v[':meta'] ?? v[':perm'];
        const prefix = v[':prefix'] ?? v[':role'];
        return { Items: this.items.filter((i) => i.sk === sk && String(i.pk).startsWith(prefix)) };
      }
      return { Items: this.items.filter((i) => i.pk === v[':pk']) };
    }
    throw new Error(`unexpected command ${(cmd as object).constructor.name}`);
  }

  route(routeKey: string, ...permissions: string[]) {
    this.items.push({ pk: `ROUTE#${routeKey}`, sk: 'META', permissions: new Set(permissions) });
  }
  perm(name: string) {
    this.items.push({ pk: `PERM#${name}`, sk: 'META' });
  }
  roleGrant(role: string, perm: string) {
    this.items.push({ pk: `ROLE#${role}`, sk: `PERM#${perm}` });
  }
  directGrant(sub: string, perm: string) {
    this.items.push({ pk: `USER#${sub}`, sk: `PERM#${perm}` });
  }
  flag(name: string, state: string, roles?: string[]) {
    this.items.push({ pk: `FLAG#${name}`, sk: 'META', state, ...(roles ? { roles: new Set(roles) } : {}) });
  }
  defaultGrant(perm: string) {
    this.items.push({ pk: 'DEFAULTS', sk: `PERM#${perm}` });
  }
  exclusion(role: string, perm: string) {
    this.items.push({ pk: `ROLE#${role}`, sk: `EXCL#${perm}` });
  }
  tokensValidAfter(sub: string, at: number) {
    this.items.push({ pk: `USER#${sub}`, sk: 'META', tokensValidAfter: at });
  }
}

const SUB = '11111111-2222-3333-4444-555555555555';
const GOOD = 'header.key.iv.ciphertext.tag';
const NOW = 1_800_000_000;

interface Setup {
  table: FakeAuthzTable;
  claims: AccessClaims;
  mfa: Map<string, boolean>;
  logs: Parameters<AuthorizerDeps['logDenial']>[0][];
  run: (routeKey: string, authorization?: string) => ReturnType<ReturnType<typeof createHandler>>;
}

function setup(): Setup {
  const table = new FakeAuthzTable();
  const claims: AccessClaims = { sub: SUB, username: 'observer1', iat: NOW };
  const mfa = new Map<string, boolean>();
  const logs: Setup['logs'] = [];
  const store = new AuthzStore({ db: table.client, table: 'authz', flagNames: FLAG_NAMES, logError: () => {} });
  const handler = createHandler({
    verify: async (jwe) => {
      if (jwe !== GOOD) throw Object.assign(new Error('JWE decryption failed'), { name: 'JweError' });
      return claims;
    },
    store,
    mfaEnabled: async (sub) => mfa.get(sub) ?? false,
    logDenial: (entry) => logs.push(entry),
  });
  const run = (routeKey: string, authorization = `Bearer ${GOOD}`) =>
    handler({ routeKey, headers: authorization ? { authorization } : {} } as unknown as APIGatewayRequestAuthorizerEventV2);
  return { table, claims, mfa, logs, run };
}

// ------------------------------------------------------------ token freshness

test('a token issued before tokensValidAfter is denied as stale_token', async () => {
  const s = setup();
  s.table.route('GET /api/profile', 'authenticated');
  s.table.tokensValidAfter(SUB, NOW + 1);
  assert.deepEqual(await s.run('GET /api/profile'), { isAuthorized: false });
  assert.deepEqual(s.logs, [{ reason: 'stale_token', routeKey: 'GET /api/profile', sub: SUB }]);
});

test('a token issued at or after tokensValidAfter is allowed', async () => {
  const s = setup();
  s.table.route('GET /api/profile', 'authenticated');
  s.table.tokensValidAfter(SUB, NOW);
  const res = await s.run('GET /api/profile');
  assert.equal(res.isAuthorized, true);
  assert.deepEqual(s.logs, []);
});

test('a token without a user record is not stale', async () => {
  const s = setup();
  s.table.route('GET /api/profile', 'authenticated');
  assert.equal((await s.run('GET /api/profile')).isAuthorized, true);
});

// ------------------------------------------------------------ route requirements

test('an unmapped route is denied as no_requirement (fail closed)', async () => {
  const s = setup();
  s.table.route('GET /api/profile', 'authenticated');
  assert.deepEqual(await s.run('PATCH /api/profile'), { isAuthorized: false });
  assert.deepEqual(s.logs, [{ reason: 'no_requirement', routeKey: 'PATCH /api/profile', sub: SUB }]);
});

test('an admin route mapped to authenticated is still denied without admin', async () => {
  const s = setup();
  s.table.route('GET /api/admin/users', 'authenticated');
  s.mfa.set(SUB, true);
  assert.deepEqual(await s.run('GET /api/admin/users'), { isAuthorized: false });
  assert.deepEqual(s.logs, [{ reason: 'missing_permission', routeKey: 'GET /api/admin/users', sub: SUB }]);
});

test('admin without MFA is denied as admin_needs_mfa; with MFA it is allowed', async () => {
  const s = setup();
  s.table.route('GET /api/admin/users', 'admin');
  s.table.perm('admin');
  s.table.roleGrant('admin', 'admin');
  s.claims['cognito:groups'] = ['admin'];
  assert.deepEqual(await s.run('GET /api/admin/users'), { isAuthorized: false });
  assert.deepEqual(s.logs, [{ reason: 'admin_needs_mfa', routeKey: 'GET /api/admin/users', sub: SUB }]);

  s.mfa.set(SUB, true);
  assert.equal((await s.run('GET /api/admin/users')).isAuthorized, true);
});

test('a non-admin route that requires admin also needs MFA', async () => {
  const s = setup();
  s.table.route('POST /api/telescopes', 'admin');
  s.table.directGrant(SUB, 'admin');
  assert.equal((await s.run('POST /api/telescopes')).isAuthorized, false);
  assert.equal(s.logs[0]?.reason, 'admin_needs_mfa');
});

test('a group (role) grant is sufficient', async () => {
  const s = setup();
  s.table.route('POST /api/observations', 'observations:submit');
  s.table.perm('observations:submit');
  s.table.roleGrant('observers', 'observations:submit');
  assert.equal((await s.run('POST /api/observations')).isAuthorized, false);
  s.claims['cognito:groups'] = ['observers'];
  assert.equal((await s.run('POST /api/observations')).isAuthorized, true);
});

test('a direct grant is sufficient', async () => {
  const s = setup();
  s.table.route('POST /api/observations', 'observations:submit');
  s.table.directGrant(SUB, 'observations:submit');
  assert.equal((await s.run('POST /api/observations')).isAuthorized, true);
});

test('every listed requirement is needed', async () => {
  const s = setup();
  s.table.route('PUT /api/telescopes/{id}', 'telescopes:manage', 'observations:submit');
  s.table.directGrant(SUB, 'telescopes:manage');
  assert.equal((await s.run('PUT /api/telescopes/{id}')).isAuthorized, false);
  assert.equal(s.logs[0]?.reason, 'missing_permission');
  s.table.directGrant(SUB, 'observations:submit');
  assert.equal((await s.run('PUT /api/telescopes/{id}')).isAuthorized, true);
});

// ------------------------------------------------------------ default grants and exclusions (T-055)

/** observer granted to everyone, excluded by admin, required by an equipment route. */
function observerSetup() {
  const s = setup();
  s.table.route('GET /api/equipment', 'observer');
  s.table.route('GET /api/me', 'authenticated');
  s.table.perm('observer');
  s.table.perm('admin');
  s.table.roleGrant('admin', 'admin');
  s.table.defaultGrant('observer');
  s.table.exclusion('admin', 'observer');
  return s;
}

test('a default grant is sufficient: every signed-in user holds it', async () => {
  const s = observerSetup();
  assert.equal((await s.run('GET /api/equipment')).isAuthorized, true);
  s.claims['cognito:groups'] = ['observers'];
  assert.equal((await s.run('GET /api/equipment')).isAuthorized, true);
});

test('an exclusion beats a default, a role grant and a direct grant', async () => {
  const s = observerSetup();
  s.claims['cognito:groups'] = ['admin'];
  assert.equal((await s.run('GET /api/equipment')).isAuthorized, false);
  assert.equal(s.logs.at(-1)?.reason, 'missing_permission');
  s.table.directGrant(SUB, 'observer');
  s.table.roleGrant('observers', 'observer');
  s.claims['cognito:groups'] = ['admin', 'observers'];
  assert.equal((await s.run('GET /api/equipment')).isAuthorized, false);
  // Leaving the excluding role restores it.
  s.claims['cognito:groups'] = ['observers'];
  assert.equal((await s.run('GET /api/equipment')).isAuthorized, true);
});

test('the authorizer and /api/me agree on defaults and exclusions', async () => {
  const s = observerSetup();
  const me = async (groups: string[]) => {
    s.claims['cognito:groups'] = groups;
    const decision = await s.run('GET /api/me');
    assert.equal(decision.isAuthorized, true);
    const res = await profileHandler({
      routeKey: 'GET /api/me',
      headers: {},
      isBase64Encoded: false,
      requestContext: { authorizer: { lambda: decision.context } },
    } as unknown as Parameters<typeof profileHandler>[0]);
    const permissions = JSON.parse((res as { body: string }).body).permissions as string[];
    assert.deepEqual(permissions, String(decision.context?.permissions).split(' ').sort());
    return permissions;
  };
  const quiet = console.log;
  console.log = () => {};
  try {
    assert.deepEqual(await me([]), ['authenticated', 'observer']);
    assert.deepEqual(await me(['admin']), ['admin', 'authenticated']);
  } finally {
    console.log = quiet;
  }
});

// ------------------------------------------------------------ context

test('the context carries sub, username, space-separated permissions, features and groups, not scope', async () => {
  const s = setup();
  s.table.route('GET /api/profile', 'authenticated');
  s.table.perm('observations:submit');
  s.table.roleGrant('observers', 'observations:submit');
  s.table.directGrant(SUB, 'telescopes:manage');
  s.claims['cognito:groups'] = ['observers'];
  assert.deepEqual(await s.run('GET /api/profile'), {
    isAuthorized: true,
    context: {
      sub: SUB,
      username: 'observer1',
      permissions: 'authenticated observations:submit telescopes:manage',
      features: '',
      groups: 'observers',
    },
  });
});

test('the context lists the flags enabled for the caller: everyone, and roles matching their groups', async () => {
  const s = setup();
  s.table.route('GET /api/profile', 'authenticated');
  s.table.flag('usage-counting', 'everyone');
  s.table.flag('researchers', 'roles', ['beta']);
  s.table.flag('retired-flag', 'everyone');

  s.claims['cognito:groups'] = ['staff', 'beta'];
  const beta = await s.run('GET /api/profile');
  assert.equal(beta.context?.features, 'researchers usage-counting');
  assert.equal(beta.context?.groups, 'beta staff');

  s.claims['cognito:groups'] = ['observers'];
  const other = await s.run('GET /api/profile');
  assert.equal(other.context?.features, 'usage-counting');
  assert.equal(other.context?.groups, 'observers');

  delete s.claims['cognito:groups'];
  const none = await s.run('GET /api/profile');
  assert.equal(none.context?.features, 'usage-counting');
  assert.equal(none.context?.groups, '');
});

test('flags do not authorize: a denied caller gets no context whatever their features', async () => {
  const s = setup();
  s.table.route('GET /api/admin/roles', 'admin');
  s.table.flag('researchers', 'everyone');
  assert.deepEqual(await s.run('GET /api/admin/roles'), { isAuthorized: false });
  assert.equal(s.logs[0].reason, 'missing_permission');
});

test('a malformed flag state is off in the context', async () => {
  const s = setup();
  s.table.route('GET /api/profile', 'authenticated');
  s.table.flag('researchers', 'on');
  s.table.flag('usage-counting', 'roles');
  s.claims['cognito:groups'] = ['beta'];
  assert.equal((await s.run('GET /api/profile')).context?.features, '');
});

// ------------------------------------------------------------ token and data failures

test('a missing, malformed or invalid token is denied as invalid_token and never logged', async () => {
  const s = setup();
  s.table.route('GET /api/profile', 'authenticated');
  for (const header of ['', 'Basic abc', 'Bearer not-the-right-token']) {
    assert.deepEqual(await s.run('GET /api/profile', header), { isAuthorized: false });
  }
  assert.equal(s.logs.length, 3);
  for (const entry of s.logs) {
    assert.equal(entry.reason, 'invalid_token');
    assert.equal(entry.routeKey, 'GET /api/profile');
    assert.equal(entry.sub, undefined);
    assert.doesNotMatch(JSON.stringify(entry), /not-the-right-token|abc/);
  }
  assert.equal(s.logs[2]?.detail, 'JweError');
});

test('a DynamoDB failure denies (fail closed) as authz_unavailable', async () => {
  const s = setup();
  s.table.route('GET /api/profile', 'authenticated');
  s.table.fail = true;
  assert.deepEqual(await s.run('GET /api/profile'), { isAuthorized: false });
  assert.deepEqual(s.logs, [
    { reason: 'authz_unavailable', routeKey: 'GET /api/profile', sub: SUB, detail: 'ProvisionedThroughputExceededException' },
  ]);
});

test('an MFA lookup failure denies an admin route', async () => {
  const s = setup();
  s.table.route('GET /api/admin/users', 'admin');
  s.table.directGrant(SUB, 'admin');
  const handler = createHandler({
    verify: async () => s.claims,
    store: new AuthzStore({ db: s.table.client, table: 'authz', logError: () => {} }),
    mfaEnabled: async () => {
      throw new Error('boom');
    },
    logDenial: (e) => s.logs.push(e),
  });
  const res = await handler({ routeKey: 'GET /api/admin/users', headers: { authorization: `Bearer ${GOOD}` } } as unknown as APIGatewayRequestAuthorizerEventV2);
  assert.equal(res.isAuthorized, false);
  assert.equal(s.logs[0]?.reason, 'authz_unavailable');
});

test('each denial logs exactly one line', async () => {
  const s = setup();
  s.table.route('GET /api/admin/users', 'admin');
  s.table.directGrant(SUB, 'admin');
  await s.run('GET /api/nowhere');
  await s.run('GET /api/admin/users');
  await s.run('GET /api/admin/users', '');
  assert.deepEqual(s.logs.map((l) => l.reason), ['no_requirement', 'admin_needs_mfa', 'invalid_token']);
});

// ------------------------------------------------------------ MFA read

test('readMfaEnabled projects only sub and mfaEnabled and is true only for true', async () => {
  const inputs: Record<string, unknown>[] = [];
  let item: Item | undefined = { sub: SUB, mfaEnabled: true };
  const db = {
    send: async (cmd: unknown) => {
      assert.ok(cmd instanceof GetCommand);
      inputs.push((cmd as GetCommand).input as Record<string, unknown>);
      return { Item: item };
    },
  } as unknown as DocClient;

  assert.equal(await readMfaEnabled(db, 'profiles', SUB), true);
  item = { sub: SUB, mfaEnabled: 'true' };
  assert.equal(await readMfaEnabled(db, 'profiles', SUB), false);
  item = undefined;
  assert.equal(await readMfaEnabled(db, 'profiles', SUB), false);

  // The IAM policy denies a GetItem without a projection (Null on dynamodb:Attributes).
  assert.ok(inputs.every((i) => typeof i.ProjectionExpression === 'string' && i.ProjectionExpression.length > 0));
  assert.deepEqual(inputs[0], {
    TableName: 'profiles',
    Key: { sub: SUB },
    ProjectionExpression: '#sub, #mfa',
    ExpressionAttributeNames: { '#sub': 'sub', '#mfa': 'mfaEnabled' },
  });
});
