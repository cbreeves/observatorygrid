import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { GetCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { AuthzStore, type DocClient } from '../src/lib/authz.ts';
import {
  enabledFlags,
  everyonePreconditionPasses,
  FLAG_NAMES,
  FLAGS,
  type FlagState,
  type FlagStates,
  isDeclaredFlag,
  isEnabled,
  parseFlagState,
  PRECONDITIONS,
} from '../src/lib/flags.ts';

const states = (entries: Record<string, FlagState>): FlagStates => new Map(Object.entries(entries));
const beta = { groups: ['beta'] };
const observer = { groups: ['observers'] };
const noGroups = { groups: [] };

// ------------------------------------------------------------ registry

test('the registry declares usage-counting, researchers, help, contact, observers, requests, costs and responses with their removal tickets', () => {
  assert.deepEqual([...FLAG_NAMES], ['contact', 'costs', 'help', 'observers', 'requests', 'researchers', 'responses', 'usage-counting']);
  assert.equal(FLAGS.requests.removeWith, 'T-068');
  assert.equal(FLAGS.costs.removeWith, 'T-118');
  assert.equal(FLAGS.responses.removeWith, 'T-078');
  assert.equal('everyoneRequires' in FLAGS.responses, false);
  assert.equal('everyoneRequires' in FLAGS.costs, false);
  assert.equal('everyoneRequires' in FLAGS.requests, false);
  assert.equal(FLAGS['usage-counting'].removeWith, 'T-016');
  assert.equal(FLAGS.contact.removeWith, 'T-114');
  assert.equal('everyoneRequires' in FLAGS.contact, false);
  assert.equal(FLAGS.observers.removeWith, 'T-061');
  assert.equal('everyoneRequires' in FLAGS.observers, false);
  assert.equal(FLAGS.researchers.removeWith, 'T-024');
  assert.equal(FLAGS.researchers.everyoneRequires, 'researcherNoticeInEffect');
  assert.equal('everyoneRequires' in FLAGS['usage-counting'], false);
  for (const name of FLAG_NAMES) assert.ok(FLAGS[name].description.length > 0);
  assert.equal(isDeclaredFlag('researchers'), true);
  assert.equal(isDeclaredFlag('retired-flag'), false);
  assert.equal(isDeclaredFlag('toString'), false);
});

// ------------------------------------------------------------ isEnabled

test('isEnabled: a declared flag with no stored state is off for everyone', () => {
  for (const s of [undefined, states({})]) {
    assert.equal(isEnabled('researchers', undefined, s), false);
    assert.equal(isEnabled('researchers', beta, s), false);
  }
});

test('isEnabled: off is off for everyone, including members of any role', () => {
  const s = states({ researchers: { state: 'off', roles: ['beta'] } });
  assert.equal(isEnabled('researchers', undefined, s), false);
  assert.equal(isEnabled('researchers', beta, s), false);
});

test('isEnabled: everyone is on for anonymous and signed-in callers', () => {
  const s = states({ researchers: { state: 'everyone', roles: [] } });
  assert.equal(isEnabled('researchers', undefined, s), true);
  assert.equal(isEnabled('researchers', noGroups, s), true);
  assert.equal(isEnabled('researchers', beta, s), true);
  // Only the flag that is on.
  assert.equal(isEnabled('usage-counting', undefined, s), false);
});

test('isEnabled: roles is on only for signed-in callers in a listed group', () => {
  const s = states({ researchers: { state: 'roles', roles: ['beta', 'staff'] } });
  assert.equal(isEnabled('researchers', beta, s), true);
  assert.equal(isEnabled('researchers', { groups: ['observers', 'staff'] }, s), true);
  assert.equal(isEnabled('researchers', observer, s), false);
  assert.equal(isEnabled('researchers', noGroups, s), false);
  assert.equal(isEnabled('researchers', undefined, s), false);
  // An empty role list enables nobody.
  assert.equal(isEnabled('researchers', beta, states({ researchers: { state: 'roles', roles: [] } })), false);
});

test('isEnabled: an undeclared flag is never enabled, even with a stored everyone state', () => {
  const s = states({ 'retired-flag': { state: 'everyone', roles: [] } });
  assert.equal(isEnabled('retired-flag', undefined, s), false);
  assert.equal(isEnabled('retired-flag', beta, s), false);
  assert.deepEqual(enabledFlags(undefined, s), []);
});

test('enabledFlags lists the declared flags enabled for the caller, sorted', () => {
  const s = states({
    'usage-counting': { state: 'everyone', roles: [] },
    researchers: { state: 'roles', roles: ['beta'] },
  });
  assert.deepEqual(enabledFlags(undefined, s), ['usage-counting']);
  assert.deepEqual(enabledFlags(observer, s), ['usage-counting']);
  assert.deepEqual(enabledFlags(beta, s), ['researchers', 'usage-counting']);
});

test('parseFlagState: stored items, with malformed ones read as off', () => {
  assert.deepEqual(parseFlagState(undefined), { state: 'off', roles: [] });
  assert.deepEqual(parseFlagState({ state: 'everyone', roles: new Set(['x']) }), { state: 'everyone', roles: [] });
  assert.deepEqual(parseFlagState({ state: 'roles', roles: new Set(['staff', 'beta']) }), { state: 'roles', roles: ['beta', 'staff'] });
  assert.deepEqual(parseFlagState({ state: 'roles', roles: ['beta', 7, ''] }), { state: 'roles', roles: ['beta'] });
  assert.deepEqual(parseFlagState({ state: 'roles' }), { state: 'roles', roles: [] });
  assert.deepEqual(parseFlagState({ state: 'on' }), { state: 'off', roles: [] });
  assert.deepEqual(parseFlagState({ state: 'EVERYONE' }), { state: 'off', roles: [] });
  assert.deepEqual(parseFlagState({}), { state: 'off', roles: [] });
});

// ------------------------------------------------------------ preconditions

test('researcherNoticeInEffect: true unless the notice version ends in -draft (or is unset)', () => {
  const check = PRECONDITIONS.researcherNoticeInEffect;
  assert.equal(check({ RESEARCHER_NOTICE_VERSION: '2026-12-01' }), true);
  assert.equal(check({ RESEARCHER_NOTICE_VERSION: '2026-12-01-draft' }), false);
  assert.equal(check({ RESEARCHER_NOTICE_VERSION: 'draft-1' }), true);
  // Fail closed when the version is missing.
  assert.equal(check({ RESEARCHER_NOTICE_VERSION: '' }), false);
  assert.equal(check({}), false);
});

test('everyonePreconditionPasses: researchers needs the notice; usage-counting needs nothing', () => {
  assert.equal(everyonePreconditionPasses('researchers', { RESEARCHER_NOTICE_VERSION: '1-draft' }), false);
  assert.equal(everyonePreconditionPasses('researchers', { RESEARCHER_NOTICE_VERSION: '1' }), true);
  assert.equal(everyonePreconditionPasses('usage-counting', {}), true);
});

test('researcherNoticeInEffect reads RESEARCHER_NOTICE_VERSION from the environment by default', () => {
  const saved = process.env.RESEARCHER_NOTICE_VERSION;
  try {
    process.env.RESEARCHER_NOTICE_VERSION = '2026-11-draft';
    assert.equal(PRECONDITIONS.researcherNoticeInEffect(), false);
    process.env.RESEARCHER_NOTICE_VERSION = '2026-11';
    assert.equal(PRECONDITIONS.researcherNoticeInEffect(), true);
  } finally {
    if (saved === undefined) delete process.env.RESEARCHER_NOTICE_VERSION;
    else process.env.RESEARCHER_NOTICE_VERSION = saved;
  }
});

// ------------------------------------------------------------ states through the versioned cache

type Item = Record<string, unknown>;

class FakeTable {
  items: Item[] = [{ pk: 'CONFIG', sk: 'VERSION', version: 1 }];
  calls: { name: string; input: Record<string, unknown> }[] = [];

  get client(): DocClient {
    return { send: (cmd: unknown) => this.send(cmd) } as unknown as DocClient;
  }
  put(item: Item) {
    this.items = this.items.filter((i) => !(i.pk === item.pk && i.sk === item.sk));
    this.items.push(item);
  }
  async send(cmd: unknown): Promise<unknown> {
    const { input } = cmd as { input: Record<string, unknown> };
    this.calls.push({ name: (cmd as object).constructor.name, input });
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
    throw new Error('unexpected command');
  }
  keysRead() {
    return this.calls.filter((c) => c.name === 'GetCommand').map((c) => (c.input.Key as Item).pk);
  }
}

test('cache: FLAG# states of the declared flags are read by key with the snapshot', async () => {
  const t = new FakeTable();
  t.put({ pk: 'FLAG#researchers', sk: 'META', state: 'roles', roles: new Set(['beta']), updatedBy: 'u1' });
  t.put({ pk: 'ROUTE#GET /api/profile', sk: 'META', permissions: new Set(['authenticated']) });
  const store = new AuthzStore({ db: t.client, table: 'authz', flagNames: FLAG_NAMES, clock: () => 0 });
  const snap = await store.snapshot();
  assert.deepEqual([...(snap?.flags ?? [])], [['researchers', { state: 'roles', roles: ['beta'] }]]);
  assert.ok(snap?.routes.has('GET /api/profile'));
  assert.deepEqual(t.keysRead().sort(), ['CONFIG', 'FLAG#contact', 'FLAG#costs', 'FLAG#help', 'FLAG#observers', 'FLAG#requests', 'FLAG#researchers', 'FLAG#responses', 'FLAG#usage-counting']);
  assert.ok(t.calls.filter((c) => c.name === 'GetCommand').every((c) => c.input.ConsistentRead === true));
});

test('cache: a stale FLAG# state for an undeclared flag is never read and has no effect', async () => {
  const t = new FakeTable();
  t.put({ pk: 'FLAG#retired-flag', sk: 'META', state: 'everyone' });
  const store = new AuthzStore({ db: t.client, table: 'authz', flagNames: FLAG_NAMES, clock: () => 0 });
  const snap = await store.snapshot();
  assert.equal(snap?.flags.has('retired-flag'), false);
  assert.ok(!t.keysRead().includes('FLAG#retired-flag'));
  assert.equal(isEnabled('retired-flag', undefined, snap?.flags), false);
  assert.deepEqual(enabledFlags(undefined, snap?.flags), []);
  // Even handed a stale state directly, evaluation ignores it.
  assert.equal(isEnabled('retired-flag', undefined, states({ 'retired-flag': { state: 'everyone', roles: [] } })), false);
});

test('cache: a flag change reaches the snapshot through the CONFIG/VERSION bump, not separate polling', async () => {
  const t = new FakeTable();
  const now = { ms: 0 };
  const store = new AuthzStore({ db: t.client, table: 'authz', flagNames: FLAG_NAMES, clock: () => now.ms });
  assert.equal(isEnabled('usage-counting', undefined, (await store.snapshot())?.flags), false);

  t.put({ pk: 'FLAG#usage-counting', sk: 'META', state: 'everyone' });
  t.put({ pk: 'CONFIG', sk: 'VERSION', version: 2 });
  // Within the interval: still the cached state, and no reads.
  const before = t.calls.length;
  now.ms += 5_000;
  assert.equal(isEnabled('usage-counting', undefined, (await store.snapshot())?.flags), false);
  assert.equal(t.calls.length, before);
  // At the next version check: reloaded.
  now.ms += 5_000;
  assert.equal(isEnabled('usage-counting', undefined, (await store.snapshot())?.flags), true);
});

test('cache: load "flags" reads only CONFIG/VERSION and FLAG# items, by key (no queries, no index)', async () => {
  const t = new FakeTable();
  t.put({ pk: 'FLAG#usage-counting', sk: 'META', state: 'everyone' });
  t.put({ pk: 'ROUTE#GET /api/profile', sk: 'META', permissions: new Set(['authenticated']) });
  const store = new AuthzStore({ db: t.client, table: 'authz', flagNames: FLAG_NAMES, load: 'flags', clock: () => 0 });
  const snap = await store.snapshot();
  assert.equal(isEnabled('usage-counting', undefined, snap?.flags), true);
  assert.equal(snap?.routes.size, 0);
  assert.equal(snap?.roleGrants.size, 0);
  assert.ok(t.calls.every((c) => c.name === 'GetCommand'));
  assert.ok(t.keysRead().every((pk) => pk === 'CONFIG' || String(pk).startsWith('FLAG#')));
});

test('cache: without flagNames no FLAG# item is read', async () => {
  const t = new FakeTable();
  t.put({ pk: 'FLAG#usage-counting', sk: 'META', state: 'everyone' });
  const store = new AuthzStore({ db: t.client, table: 'authz', clock: () => 0 });
  assert.equal((await store.snapshot())?.flags.size, 0);
  assert.deepEqual(t.keysRead(), ['CONFIG']);
});

// ------------------------------------------------------------ generated site copy

test('site/src/features/flags.ts is the generated copy of the registry', async () => {
  // A variable specifier: the script is plain JavaScript with no type declarations.
  const script = '../scripts/gen-flag-names.mjs';
  const { render, OUTPUT } = (await import(script)) as { render: () => string; OUTPUT: string };
  assert.equal(readFileSync(OUTPUT, 'utf8'), render(), 'out of date: run npm --prefix api run gen:flags');
});

test('the generated copy has the names and descriptions only', async () => {
  const script = '../scripts/gen-flag-names.mjs';
  const { render } = (await import(script)) as { render: (flags?: unknown) => string };
  const text = render({ 'b-flag': { description: "It's b", removeWith: 'T-1' }, a: { description: 'A', removeWith: 'T-2', everyoneRequires: 'x' } });
  assert.match(text, /export const FLAG_NAMES = \['a', 'b-flag'\] as const;/);
  assert.match(text, /  a: 'A',\n  'b-flag': 'It\\'s b',/);
  assert.doesNotMatch(text, /T-1|T-2|everyoneRequires/);
});
