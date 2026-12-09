// SPDX-License-Identifier: Apache-2.0
// The equipment API (docs/design/equipment.md §6, §7), against an in-memory table and a stub KMS (no AWS).
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import { DecryptCommand, EncryptCommand } from '@aws-sdk/client-kms';
import { QueryCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import type { DocClient } from '../src/lib/authz.ts';
import { setUsageWriter } from '../src/lib/usage.ts';
import { createHandler, equipmentRoutes, type EquipmentDeps } from '../src/handlers/equipment.ts';
import { computeCapabilities, type Item as EquipmentItem, type Train } from '../../shared/equipment/index.ts';

type Item = Record<string, unknown>;

const SUB = '0f1e2d3c-aaaa-4bbb-8ccc-111111111111';
const OTHER = '9a8b7c6d-dddd-4eee-8fff-222222222222';
const PK = `USER#${SUB}`;
const DATA_KEY = 'arn:aws:kms:eu-west-2:000000000000:key/data-key-for-tests';
/** A location that must never appear in a log, an error body or the table. */
const LAT = 51.4769123;
const LON = -0.0005432;

function awsError(name: string): Error {
  const err = new Error(name);
  err.name = name;
  return err;
}

// ------------------------------------------------------------ fake DynamoDB

/**
 * EquipmentTable: Query on pk (paginated, consistent), and TransactWriteItems of Put, Update (`SET #rev = :next`)
 * and Delete with the conditions equipment.ts uses. A failed condition cancels the whole transaction.
 */
class FakeDb {
  rows: Item[] = [];
  pageSize = 3;
  transactions: Item[][] = [];
  calls: { name: string; input: Item }[] = [];
  beforeTransact: (() => void) | undefined;

  get client(): DocClient {
    return { send: (cmd: unknown) => this.send(cmd) } as unknown as DocClient;
  }

  find(pk: unknown, sk: unknown) {
    return this.rows.find((r) => r.pk === pk && r.sk === sk);
  }

  async send(cmd: unknown): Promise<unknown> {
    const { input } = cmd as { input: Item };
    this.calls.push({ name: (cmd as object).constructor.name, input });
    assert.equal(input.TableName ?? 'equipment', 'equipment');
    if (cmd instanceof QueryCommand) return this.query(input);
    if (cmd instanceof TransactWriteCommand) return this.transact(input.TransactItems as Item[]);
    throw new Error(`unexpected command ${(cmd as object).constructor.name}`);
  }

  query(input: Item) {
    assert.equal(input.KeyConditionExpression, 'pk = :pk');
    assert.equal(input.ConsistentRead, true);
    const pk = (input.ExpressionAttributeValues as Item)[':pk'];
    const matches = this.rows.filter((r) => r.pk === pk).sort((a, b) => String(a.sk).localeCompare(String(b.sk)));
    const startKey = input.ExclusiveStartKey as Item | undefined;
    const start = startKey ? matches.findIndex((r) => r.sk === startKey.sk) + 1 : 0;
    const page = matches.slice(start, start + this.pageSize).map((r) => structuredClone(r));
    const more = start + this.pageSize < matches.length;
    return { Items: page, LastEvaluatedKey: more ? { pk, sk: page[page.length - 1].sk } : undefined };
  }

  check(row: Item | undefined, input: Item): boolean {
    const expr = input.ConditionExpression as string | undefined;
    if (!expr) return true;
    const names = (input.ExpressionAttributeNames ?? {}) as Record<string, string>;
    const values = (input.ExpressionAttributeValues ?? {}) as Item;
    let m: RegExpExecArray | null;
    if ((m = /^attribute_not_exists\((#\w+)\)$/.exec(expr))) return row?.[names[m[1]]] === undefined;
    if ((m = /^(#\w+) = (:\w+)$/.exec(expr))) return row !== undefined && row[names[m[1]]] === values[m[2]];
    throw new Error(`unexpected condition ${expr}`);
  }

  transact(ops: Item[]) {
    this.beforeTransact?.();
    assert.ok(ops.length <= 100, 'at most 100 items in a transaction');
    const parsed = ops.map((op) => {
      const [kind, input] = Object.entries(op)[0] as [string, Item];
      assert.equal(input.TableName, 'equipment');
      const key = kind === 'Put' ? (input.Item as Item) : (input.Key as Item);
      return { kind, input, key };
    });
    const keys = parsed.map(({ key }) => `${key.pk}\u0000${key.sk}`);
    assert.equal(new Set(keys).size, keys.length, 'one operation per item');
    if (parsed.some(({ input, key }) => !this.check(this.find(key.pk, key.sk), input))) throw awsError('TransactionCanceledException');
    for (const { kind, input, key } of parsed) {
      if (kind === 'Put') {
        this.rows = this.rows.filter((r) => !(r.pk === key.pk && r.sk === key.sk));
        this.rows.push(structuredClone(input.Item as Item));
      } else if (kind === 'Delete') {
        this.rows = this.rows.filter((r) => !(r.pk === key.pk && r.sk === key.sk));
      } else {
        assert.equal(kind, 'Update');
        assert.equal(input.UpdateExpression, 'SET #rev = :next');
        let row = this.find(key.pk, key.sk);
        if (!row) this.rows.push((row = { ...key }));
        row.rev = (input.ExpressionAttributeValues as Item)[':next'];
      }
    }
    this.transactions.push(ops);
    return {};
  }

  dump(): string {
    return JSON.stringify(this.rows);
  }
}

// ------------------------------------------------------------ fake KMS

/** Ciphertexts are random bytes; the plaintext and its context are kept aside, as KMS would. */
class FakeKms {
  sealed = new Map<string, { plaintext: string; context: Item; keyId: string }>();
  calls: { name: string; input: Item }[] = [];
  failEncrypt = false;
  failDecrypt = false;

  async send(cmd: EncryptCommand | DecryptCommand): Promise<{ CiphertextBlob?: Uint8Array; Plaintext?: Uint8Array }> {
    const input = cmd.input as Item;
    this.calls.push({ name: cmd.constructor.name, input });
    if (cmd instanceof EncryptCommand) {
      if (this.failEncrypt) throw awsError('KMSInternalException');
      const blob = randomBytes(48);
      this.sealed.set(blob.toString('base64'), {
        plaintext: Buffer.from(input.Plaintext as Uint8Array).toString('utf8'),
        context: structuredClone(input.EncryptionContext as Item),
        keyId: String(input.KeyId),
      });
      return { CiphertextBlob: blob };
    }
    if (this.failDecrypt) throw awsError('KMSInternalException');
    const entry = this.sealed.get(Buffer.from(input.CiphertextBlob as Uint8Array).toString('base64'));
    // A different context, key or a tampered ciphertext: KMS refuses.
    if (!entry || JSON.stringify(entry.context) !== JSON.stringify(input.EncryptionContext) || entry.keyId !== input.KeyId) {
      throw awsError('InvalidCiphertextException');
    }
    return { Plaintext: Buffer.from(entry.plaintext, 'utf8') };
  }

  /** A ciphertext as stored, made for `sub`. */
  seal(location: { latitude: number; longitude: number }, sub: string): string {
    const blob = randomBytes(48).toString('base64');
    this.sealed.set(blob, { plaintext: JSON.stringify(location), context: { purpose: 'site-location', sub }, keyId: DATA_KEY });
    return blob;
  }
}

// ------------------------------------------------------------ helpers

let db: FakeDb;
let kms: FakeKms;
let logs: string[];
const original = { log: console.log, error: console.error };

beforeEach(() => {
  db = new FakeDb();
  kms = new FakeKms();
  logs = [];
  process.env.USAGE_TABLE = 'usage';
  setUsageWriter(async () => {});
  console.log = (...args: unknown[]) => void logs.push(args.map(String).join(' '));
  console.error = (...args: unknown[]) => void logs.push(args.map((a) => (a instanceof Error ? `${a.name}: ${a.message} ${a.stack}` : String(a))).join(' '));
});

afterEach(() => {
  console.log = original.log;
  console.error = original.error;
  setUsageWriter(undefined);
  delete process.env.USAGE_TABLE;
});

function deps(): EquipmentDeps {
  return { db: db.client, table: 'equipment', kms, dataKeyId: DATA_KEY, clock: () => Date.parse('2026-12-09T12:00:00.000Z') };
}

interface CallOpts {
  sub?: string;
  permissions?: string[];
  features?: string;
}

async function call(routeKey: string, id?: string, body?: unknown, opts: CallOpts = {}) {
  const event = {
    routeKey,
    headers: {},
    pathParameters: id === undefined ? undefined : { id },
    body: body === undefined ? undefined : JSON.stringify(body),
    isBase64Encoded: false,
    requestContext: {
      authorizer: {
        lambda: {
          sub: opts.sub ?? SUB,
          username: 'ada',
          permissions: (opts.permissions ?? ['authenticated', 'observer']).join(' '),
          features: opts.features ?? 'observers',
        },
      },
    },
  } as unknown as APIGatewayProxyEventV2;
  const result = await createHandler(deps)(event);
  return { status: result.statusCode, body: JSON.parse(String(result.body)) as Item, raw: String(result.body) };
}

const getAll = (opts?: CallOpts) => call('GET /api/equipment', undefined, undefined, opts);
const post = (kind: 'items' | 'trains' | 'sites', id: string, body: unknown, opts?: CallOpts) => call(`POST /api/equipment/${kind}/{id}`, id, body, opts);
const put = (kind: 'items' | 'trains' | 'sites', id: string, body: unknown, opts?: CallOpts) => call(`PUT /api/equipment/${kind}/{id}`, id, body, opts);
const del = (kind: 'items' | 'trains' | 'sites', id: string, opts?: CallOpts) => call(`DELETE /api/equipment/${kind}/{id}`, id, undefined, opts);

const SCOPE = { kind: 'optics', name: 'Refractor', design: 'refractor', apertureMm: 80, focalLengthMm: 480, weightKg: 3 };
const REDUCER = { kind: 'corrector', name: 'Reducer', type: 'reducer', factor: 0.8 };
const CAMERA = { kind: 'camera', name: 'Mono camera', cameraKind: 'astro', colour: 'mono', pixelUm: 3.76, widthPx: 6248, heightPx: 4176, weightKg: 0.7 };
const GUIDE_CAMERA = { kind: 'camera', name: 'Guide camera', cameraKind: 'planetary', colour: 'mono', pixelUm: 2.9, widthPx: 1936, heightPx: 1096 };
const MOUNT = { kind: 'mount', name: 'Mount', mountType: 'geq', payloadKg: 15 };
const FILTER = { kind: 'filter', name: 'Ha', filterKind: 'Ha', size: '2in' };
const WHEEL = { kind: 'filter-wheel', name: 'Wheel', slots: 5, size: '2in' };
const SITE = { name: 'Back garden', location: { latitude: LAT, longitude: LON }, timeZone: 'Europe/London', seeingArcsec: 2.5, bortle: 5 };
const TRAIN = { name: 'Wide field', mountId: 'mount', opticsId: 'scope', cameraId: 'cam' };

/** Creates the inventory a train needs, through the API. */
async function seedInventory() {
  for (const [id, item] of [['scope', SCOPE], ['cam', CAMERA], ['mount', MOUNT], ['reducer', REDUCER], ['ha', FILTER], ['wheel', WHEEL], ['guidecam', GUIDE_CAMERA]] as const) {
    assert.equal((await post('items', id, item)).status, 201, id);
  }
}

const stored = (sk: string, pk = PK) => db.find(pk, sk);
const ALL_ROUTES = Object.keys(equipmentRoutes(deps));

// ------------------------------------------------------------ the gate: flag, permission, principal

test('every route is behind the observers flag and the observer permission', () => {
  const routes = equipmentRoutes(deps);
  assert.equal(ALL_ROUTES.length, 11);
  for (const [key, route] of Object.entries(routes)) {
    assert.equal(route.auth, 'observer', key);
    assert.equal(route.flag, 'observers', key);
  }
});

test('flag off: every route answers 404 not_found and touches nothing', async () => {
  for (const key of ALL_ROUTES) {
    const res = await call(key, key.includes('{id}') ? 'x' : undefined, {}, { features: 'researchers' });
    assert.equal(res.status, 404, key);
    assert.deepEqual(res.body, { error: 'not_found' }, key);
  }
  assert.deepEqual(db.calls, []);
  assert.deepEqual(kms.calls, []);
});

test('without observer (an admin, excluded by role): every route is 403 from the code, and touches nothing', async () => {
  for (const key of ALL_ROUTES) {
    const res = await call(key, key.includes('{id}') ? 'x' : undefined, {}, { permissions: ['authenticated', 'admin', 'usage:read'] });
    assert.equal(res.status, 403, key);
    assert.equal(res.body.error, 'forbidden', key);
  }
  assert.deepEqual(db.calls, []);
});

test('a request without an authorizer principal is refused', async () => {
  const event = { routeKey: 'GET /api/equipment', headers: {}, requestContext: {} } as unknown as APIGatewayProxyEventV2;
  assert.equal((await createHandler(deps)(event)).statusCode, 500);
  assert.deepEqual(db.calls, []);
});

// ------------------------------------------------------------ isolation: keys come from the principal only

test("another observer's records are never reachable: every key is the caller's partition", async () => {
  db.rows.push(
    { pk: `USER#${OTHER}`, sk: 'ITEM#scope', data: { id: 'scope', ...SCOPE, name: 'Their scope' } },
    { pk: `USER#${OTHER}`, sk: 'SITE#home', data: { id: 'home', name: 'Their home', timeZone: 'UTC' }, locationCiphertext: kms.seal({ latitude: 1, longitude: 2 }, OTHER) },
    { pk: `USER#${OTHER}`, sk: 'PROFILE', data: { aavsoCode: 'THEM' }, rev: 7 },
  );
  const before = structuredClone(db.rows);

  const all = await getAll();
  assert.equal(all.status, 200);
  assert.deepEqual(all.body, { items: [], trains: [], sites: [], profile: {}, limits: { items: 200, trains: 50, sites: 10 } });

  // Their ids are unknown in the caller's partition, whatever the body says about whose they are.
  assert.equal((await put('items', 'scope', { ...SCOPE, pk: `USER#${OTHER}`, sub: OTHER })).status, 404);
  assert.equal((await del('items', 'scope')).status, 404);
  assert.equal((await del('sites', 'home')).status, 404);
  assert.equal((await put('sites', 'home', SITE)).status, 404);
  assert.deepEqual(db.rows, before);

  // A create with a foreign pk in the body still lands in the caller's partition, without the extra fields.
  assert.equal((await post('items', 'scope', { ...SCOPE, pk: `USER#${OTHER}`, sk: 'PROFILE', sub: OTHER })).status, 201);
  assert.deepEqual(stored('ITEM#scope')?.data, { id: 'scope', ...SCOPE });
  assert.equal((stored('ITEM#scope', `USER#${OTHER}`)!.data as Item).name, 'Their scope');

  for (const c of db.calls) {
    if (c.name === 'QueryCommand') assert.equal((c.input.ExpressionAttributeValues as Item)[':pk'], PK);
    if (c.name === 'TransactWriteCommand') {
      for (const op of c.input.TransactItems as Item[]) {
        const inner = Object.values(op)[0] as Item;
        assert.equal(((inner.Item ?? inner.Key) as Item).pk, PK);
      }
    }
  }
});

test('a ciphertext made for another observer does not open under the caller (bound to the sub)', async () => {
  db.rows.push({ pk: PK, sk: 'SITE#copied', data: { id: 'copied', name: 'Copied', timeZone: 'UTC' }, locationCiphertext: kms.seal({ latitude: LAT, longitude: LON }, OTHER) });
  const res = await getAll();
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.sites, [{ id: 'copied', name: 'Copied', timeZone: 'UTC', location: null, locationUnavailable: true }]);
  assert.ok(!res.raw.includes(String(LAT)));
});

// ------------------------------------------------------------ items

test('POST creates an item with the id from the path; GET lists it', async () => {
  const res = await post('items', 'scope', SCOPE);
  assert.equal(res.status, 201);
  assert.deepEqual(res.body, { item: { id: 'scope', ...SCOPE }, trains: [] });
  const row = stored('ITEM#scope')!;
  assert.deepEqual(row.data, { id: 'scope', ...SCOPE });
  assert.equal(row.updatedAt, '2026-12-09T12:00:00.000Z');
  assert.deepEqual((await getAll()).body.items, [{ id: 'scope', ...SCOPE }]);
});

test('validation errors are 400 with every field error, and nothing is written', async () => {
  const res = await post('items', 'scope', { kind: 'optics', name: '', apertureMm: 5, focalLengthMm: 'long' });
  assert.equal(res.status, 400);
  assert.equal(res.body.error, 'invalid');
  assert.deepEqual(res.body.fields, { name: 'required', design: 'required', apertureMm: 'too_low', focalLengthMm: 'invalid' });
  const noKind = await post('items', 'scope', { name: 'x' });
  assert.equal(noKind.status, 400);
  assert.deepEqual(noKind.body.fields, { kind: 'required' });
  assert.deepEqual(db.transactions, []);
});

test('an id in the body must match the path, and a bad path id is refused', async () => {
  const res = await post('items', 'scope', { ...SCOPE, id: 'other' });
  assert.equal(res.status, 400);
  assert.deepEqual(res.body.fields, { id: 'invalid' });
  assert.deepEqual((await post('items', 'bad id!', SCOPE)).body.fields, { id: 'invalid' });
  assert.equal((await post('items', 'scope', { ...SCOPE, id: 'scope' })).status, 201);
});

test('malformed JSON is 400 bad_json', async () => {
  const event = {
    routeKey: 'POST /api/equipment/items/{id}', headers: {}, pathParameters: { id: 'x' }, body: '{nope', isBase64Encoded: false,
    requestContext: { authorizer: { lambda: { sub: SUB, permissions: 'authenticated observer', features: 'observers' } } },
  } as unknown as APIGatewayProxyEventV2;
  const res = await createHandler(deps)(event);
  assert.equal(res.statusCode, 400);
  assert.equal(JSON.parse(String(res.body)).error, 'bad_json');
});

test('POST of an existing id is 409 exists; PUT and DELETE of a missing one are 404', async () => {
  await post('items', 'scope', SCOPE);
  assert.equal((await post('items', 'scope', SCOPE)).body.error, 'exists');
  assert.equal((await put('items', 'nope', SCOPE)).status, 404);
  assert.equal((await del('items', 'nope')).status, 404);
});

test('limits: 200 items, 50 trains, 10 sites', async () => {
  for (let i = 0; i < 200; i++) db.rows.push({ pk: PK, sk: `ITEM#i${i}`, data: { id: `i${i}`, ...FILTER } });
  const items = await post('items', 'one-more', SCOPE);
  assert.equal(items.status, 409);
  assert.equal(items.body.error, 'limit');
  // Editing still works at the limit.
  assert.equal((await put('items', 'i0', { ...FILTER, name: 'Renamed' })).status, 200);

  db.rows = [];
  await seedInventory();
  for (let i = 0; i < 50; i++) db.rows.push({ pk: PK, sk: `TRAIN#t${i}`, data: { id: `t${i}`, ...TRAIN }, summary: {} });
  const trains = await post('trains', 'one-more', TRAIN);
  assert.equal(trains.status, 409);
  assert.equal(trains.body.error, 'limit');

  for (let i = 0; i < 10; i++) db.rows.push({ pk: PK, sk: `SITE#s${i}`, data: { id: `s${i}`, name: 's', timeZone: 'UTC' }, locationCiphertext: 'x' });
  const sites = await post('sites', 'one-more', SITE);
  assert.equal(sites.status, 409);
  assert.equal(sites.body.error, 'limit');
  assert.ok(!sites.raw.includes(String(LAT)));
  assert.deepEqual(kms.calls, [], 'nothing is encrypted for a refused site');
});

test('deleting an item a train uses is 409 in_use listing the trains; unused, it is deleted', async () => {
  await seedInventory();
  await post('trains', 'wide', TRAIN);
  await post('trains', 'narrow', { ...TRAIN, name: 'Narrow', correctorId: 'reducer' });
  const res = await del('items', 'scope');
  assert.equal(res.status, 409);
  assert.equal(res.body.error, 'in_use');
  assert.deepEqual(res.body.trains, [{ id: 'narrow', name: 'Narrow' }, { id: 'wide', name: 'Wide field' }]);
  assert.ok(stored('ITEM#scope'));

  // Any slot counts: a filter in a wheel slot.
  await put('trains', 'wide', { ...TRAIN, wheelId: 'wheel', wheelSlots: { '1': 'ha' } });
  assert.deepEqual((await del('items', 'ha')).body.trains, [{ id: 'wide', name: 'Wide field' }]);

  assert.equal((await del('items', 'guidecam')).status, 200);
  assert.equal(stored('ITEM#guidecam'), undefined);
});

test('editing an item recomputes every affected train summary in the same transaction', async () => {
  await seedInventory();
  await post('trains', 'wide', TRAIN);
  await post('trains', 'reduced', { ...TRAIN, name: 'Reduced', correctorId: 'reducer' });
  await post('trains', 'other', { ...TRAIN, name: 'Other', opticsId: 'scope', cameraId: 'guidecam' });
  const scaleBefore = (stored('TRAIN#wide')!.summary as Item).imageScaleArcsecPerPx;
  const otherBefore = structuredClone(stored('TRAIN#other')!);
  const txBefore = db.transactions.length;

  const res = await put('items', 'cam', { ...CAMERA, pixelUm: 2.4 });
  assert.equal(res.status, 200);
  assert.equal(db.transactions.length, txBefore + 1, 'one transaction');
  const tx = db.transactions.at(-1)!;
  const keys = tx.map((op) => {
    const inner = Object.values(op)[0] as Item;
    return String(((inner.Item ?? inner.Key) as Item).sk);
  });
  assert.deepEqual(keys.sort(), ['ITEM#cam', 'PROFILE', 'TRAIN#reduced', 'TRAIN#wide']);

  const items = db.rows.filter((r) => String(r.sk).startsWith('ITEM#')).map((r) => r.data as EquipmentItem);
  for (const id of ['wide', 'reduced']) {
    const row = stored(`TRAIN#${id}`)!;
    assert.deepEqual(row.summary, JSON.parse(JSON.stringify(computeCapabilities(row.data as Train, items))), id);
  }
  const scaleAfter = (stored('TRAIN#wide')!.summary as Item).imageScaleArcsecPerPx as number;
  assert.notEqual(scaleAfter, scaleBefore);
  assert.ok(Math.abs(scaleAfter - (206.265 * 2.4) / 480) < 0.01, `scale ${scaleAfter}`);
  assert.deepEqual((res.body.trains as Item[]).map((t) => t.id).sort(), ['reduced', 'wide']);
  // The train that doesn't use the camera is untouched.
  assert.deepEqual(stored('TRAIN#other'), otherBefore);
});

test('an item edit that would leave a train invalid is 409 breaks_trains, and nothing changes', async () => {
  await seedInventory();
  await post('trains', 'wide', { ...TRAIN, wheelId: 'wheel', wheelSlots: { '5': 'ha' } });
  const snapshot = db.dump();
  const shrink = await put('items', 'wheel', { ...WHEEL, slots: 3 });
  assert.equal(shrink.status, 409);
  assert.equal(shrink.body.error, 'breaks_trains');
  assert.deepEqual(shrink.body.trains, [{ id: 'wide', name: 'Wide field', fields: { 'wheelSlots.5': 'invalid' } }]);
  const kind = await put('items', 'scope', { ...MOUNT });
  assert.equal(kind.status, 409);
  assert.deepEqual((kind.body.trains as Item[])[0].fields, { opticsId: 'wrong_kind' });
  assert.equal(db.dump(), snapshot);
});

// ------------------------------------------------------------ trains

test('a train write validates its references and stores its summary', async () => {
  await seedInventory();
  const bad = await post('trains', 'wide', { ...TRAIN, opticsId: 'cam', cameraId: 'missing' });
  assert.equal(bad.status, 400);
  assert.deepEqual(bad.body.fields, { opticsId: 'wrong_kind', cameraId: 'missing_item' });

  const res = await post('trains', 'wide', { ...TRAIN, correctorId: 'reducer' });
  assert.equal(res.status, 201);
  const row = stored('TRAIN#wide')!;
  const items = db.rows.filter((r) => String(r.sk).startsWith('ITEM#')).map((r) => r.data as EquipmentItem);
  assert.deepEqual(row.data, { id: 'wide', ...TRAIN, correctorId: 'reducer' });
  assert.deepEqual(row.summary, JSON.parse(JSON.stringify(computeCapabilities(row.data as Train, items))));
  assert.equal((row.summary as Item).effectiveFocalLengthMm, 384);
  assert.deepEqual((res.body.train as Item).summary, row.summary);

  const all = await getAll();
  assert.deepEqual(all.body.trains, [{ ...(row.data as Item), summary: row.summary }]);

  assert.equal((await put('trains', 'wide', { ...TRAIN, name: 'Renamed' })).status, 200);
  assert.equal((stored('TRAIN#wide')!.summary as Item).effectiveFocalLengthMm, 480);
  assert.equal((await del('trains', 'wide')).status, 200);
  assert.equal(stored('TRAIN#wide'), undefined);
  assert.equal((await del('trains', 'wide')).status, 404);
});

test("a train's summary uses its site's seeing and sky", async () => {
  await seedInventory();
  await post('sites', 'home', SITE);
  await post('trains', 'wide', { ...TRAIN, siteId: 'home' });
  const sampling = (stored('TRAIN#wide')!.summary as { sampling: Item }).sampling;
  assert.notEqual(sampling.state, 'unknown');
  const away = await post('trains', 'away', { ...TRAIN, siteId: 'nowhere' });
  assert.equal(away.status, 400);
  assert.deepEqual(away.body.fields, { siteId: 'missing_item' });
});

// ------------------------------------------------------------ sites and locations

test('a site location is encrypted with the data key and context { purpose: site-location, sub }; only ciphertext is stored', async () => {
  const res = await post('sites', 'home', SITE);
  assert.equal(res.status, 201);
  assert.deepEqual(res.body.site, { id: 'home', ...SITE });

  assert.equal(kms.calls.length, 1);
  const [enc] = kms.calls;
  assert.equal(enc.name, 'EncryptCommand');
  assert.equal(enc.input.KeyId, DATA_KEY);
  assert.deepEqual(enc.input.EncryptionContext, { purpose: 'site-location', sub: SUB });

  const row = stored('SITE#home')!;
  assert.deepEqual(row.data, { id: 'home', name: 'Back garden', timeZone: 'Europe/London', seeingArcsec: 2.5, bortle: 5 });
  assert.equal(typeof row.locationCiphertext, 'string');
  assert.ok(kms.sealed.has(String(row.locationCiphertext)), 'the stored value is the KMS ciphertext');
  assert.ok(!db.dump().includes(String(LAT)) && !db.dump().includes(String(LON)), 'no location in the clear in the table');
  assert.ok(!db.dump().includes('latitude'), 'no location fields in the table');

  // The owner's GET decrypts it, with the same context.
  const all = await getAll();
  assert.deepEqual(all.body.sites, [{ id: 'home', ...SITE }]);
  const dec = kms.calls.at(-1)!;
  assert.equal(dec.name, 'DecryptCommand');
  assert.deepEqual(dec.input.EncryptionContext, { purpose: 'site-location', sub: SUB });
  assert.equal(dec.input.KeyId, DATA_KEY);

  // Never logged.
  assert.ok(!logs.join('\n').includes(String(LAT)) && !logs.join('\n').includes(String(LON)));
});

test('editing a site re-encrypts its location and recomputes the trains that use it', async () => {
  await seedInventory();
  await post('sites', 'home', SITE);
  await post('trains', 'wide', { ...TRAIN, siteId: 'home' });
  await post('trains', 'nosite', TRAIN);
  const before = stored('SITE#home')!.locationCiphertext;
  const res = await put('sites', 'home', { ...SITE, seeingArcsec: 6, location: { latitude: 10.5, longitude: 20.25 } });
  assert.equal(res.status, 200);
  assert.notEqual(stored('SITE#home')!.locationCiphertext, before);
  assert.equal(((stored('TRAIN#wide')!.summary as { sampling: Item }).sampling).state, 'over');
  assert.deepEqual((res.body.trains as Item[]).map((t) => t.id), ['wide']);
  assert.deepEqual((await getAll()).body.sites, [{ id: 'home', ...SITE, seeingArcsec: 6, location: { latitude: 10.5, longitude: 20.25 } }]);
});

test('deleting a site a train uses is 409 in_use listing the trains; unused, it is deleted', async () => {
  await seedInventory();
  await post('sites', 'home', SITE);
  await post('trains', 'wide', { ...TRAIN, siteId: 'home' });
  const res = await del('sites', 'home');
  assert.equal(res.status, 409);
  assert.equal(res.body.error, 'in_use');
  assert.deepEqual(res.body.trains, [{ id: 'wide', name: 'Wide field' }]);
  await put('trains', 'wide', TRAIN);
  assert.equal((await del('sites', 'home')).status, 200);
  assert.equal(stored('SITE#home'), undefined);
});

test('site validation errors never echo the location', async () => {
  const res = await post('sites', 'home', { ...SITE, location: { latitude: 91.4769123, longitude: LON } });
  assert.equal(res.status, 400);
  assert.deepEqual(res.body.fields, { 'location.latitude': 'too_high' });
  assert.ok(!res.raw.includes('91.4769123') && !res.raw.includes(String(LON)));
  assert.ok(!logs.join('\n').includes('91.4769123'));
  assert.deepEqual(kms.calls, []);
});

test('a decrypt failure lists the site without a location, and leaks neither location nor ciphertext', async () => {
  await post('sites', 'home', SITE);
  const ciphertext = String(stored('SITE#home')!.locationCiphertext);
  kms.failDecrypt = true;
  logs = [];
  const res = await getAll();
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.sites, [{ id: 'home', name: 'Back garden', timeZone: 'Europe/London', seeingArcsec: 2.5, bortle: 5, location: null, locationUnavailable: true }]);
  for (const text of [res.raw, logs.join('\n')]) {
    assert.ok(!text.includes(String(LAT)) && !text.includes(String(LON)));
    assert.ok(!text.includes(ciphertext));
  }
  assert.match(logs.join('\n'), /site-location-unavailable.*decrypt failed \(KMSInternalException\)/);
});

test('a tampered ciphertext is refused by KMS and reads as unavailable', async () => {
  await post('sites', 'home', SITE);
  const row = stored('SITE#home')!;
  const bytes = Buffer.from(String(row.locationCiphertext), 'base64');
  bytes[0] ^= 1;
  row.locationCiphertext = bytes.toString('base64');
  assert.equal(((await getAll()).body.sites as Item[])[0].locationUnavailable, true);
});

test('an encrypt failure is a generic 500, writes nothing and leaks no location', async () => {
  kms.failEncrypt = true;
  const res = await post('sites', 'home', SITE);
  assert.equal(res.status, 500);
  assert.deepEqual(res.body, { error: 'internal', message: 'Something went wrong. Please try again.' });
  assert.equal(stored('SITE#home'), undefined);
  assert.ok(!logs.join('\n').includes(String(LAT)) && !logs.join('\n').includes(String(LON)));
});

// ------------------------------------------------------------ profile

test('PUT profile validates and stores the observer profile; GET includes it', async () => {
  const bad = await call('PUT /api/equipment/profile', undefined, { programs: ['nope'], travelKm: -1 });
  assert.equal(bad.status, 400);
  assert.deepEqual(bad.body.fields, { programs: 'invalid', travelKm: 'too_low' });

  const profile = { aavsoCode: 'abc', programs: ['aavso', 'exoclock'], travelKm: 50, availability: { weekdays: [5, 6], blackouts: [] } };
  const res = await call('PUT /api/equipment/profile', undefined, profile);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.profile, { ...profile, aavsoCode: 'ABC' });
  assert.deepEqual(stored('PROFILE')!.data, { ...profile, aavsoCode: 'ABC' });
  assert.deepEqual((await getAll()).body.profile, { ...profile, aavsoCode: 'ABC' });

  // Writes elsewhere keep the profile (they only bump the revision).
  await post('items', 'scope', SCOPE);
  assert.deepEqual(stored('PROFILE')!.data, { ...profile, aavsoCode: 'ABC' });
});

// ------------------------------------------------------------ concurrency

test('every write checks and bumps the partition revision; a concurrent write is 409 conflict', async () => {
  await post('items', 'scope', SCOPE);
  assert.equal(stored('PROFILE')!.rev, 1);
  await post('items', 'cam', CAMERA);
  assert.equal(stored('PROFILE')!.rev, 2);

  // Another request writes between this one's read and its write.
  db.beforeTransact = () => {
    stored('PROFILE')!.rev = 99;
    db.beforeTransact = undefined;
  };
  const res = await post('items', 'mount', MOUNT);
  assert.equal(res.status, 409);
  assert.equal(res.body.error, 'conflict');
  assert.equal(stored('ITEM#mount'), undefined);
});
