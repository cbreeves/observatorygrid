import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { Routes } from '../src/lib/middleware.ts';
import { FLAG_NAMES, isDeclaredFlag } from '../src/lib/flags.ts';
import { routes as adminRoutes } from '../src/handlers/admin.ts';
import { routes as authRoutes } from '../src/handlers/auth.ts';
import { routes as costsRoutes } from '../src/handlers/costs.ts';
import { routes as equipmentRoutes } from '../src/handlers/equipment.ts';
import { routes as inboxRoutes } from '../src/handlers/inbox.ts';
import { routes as profileRoutes } from '../src/handlers/profile.ts';
import { routes as requestsRoutes } from '../src/handlers/requests.ts';
import { routes as researcherRoutes } from '../src/handlers/researcher.ts';
import { routes as responsesRoutes } from '../src/handlers/responses.ts';
import { routes as usageCollectRoutes } from '../src/handlers/usage-collect.ts';
import { routes as usageReadRoutes } from '../src/handlers/usage-read.ts';

const template = new URL('../../infrastructure/api.yaml', import.meta.url);

/** The route resources of the template: key, and whether they use the JWE authorizer. */
export function templateRoutes(text: string): { key: string; jwe: boolean }[] {
  const found: { key: string; jwe: boolean }[] = [];
  // Each route resource starts at a two-space-indented name and runs to the next one.
  for (const block of text.split(/^(?=  [A-Za-z0-9]+:\s*$)/m)) {
    const key = /^\s+RouteKey:\s*(.+?)\s*$/m.exec(block)?.[1];
    if (key) found.push({ key, jwe: /AuthorizerId:\s*!Ref JweAuthorizer\b/.test(block) });
  }
  return found;
}

const handlerTables: Record<string, Routes> = {
  admin: adminRoutes, auth: authRoutes, costs: costsRoutes, equipment: equipmentRoutes, inbox: inboxRoutes, profile: profileRoutes, requests: requestsRoutes, researcher: researcherRoutes, responses: responsesRoutes, 'usage-collect': usageCollectRoutes, 'usage-read': usageReadRoutes,
};

/** Returns problems found; empty when the template and the handler tables agree. */
export function compare(tpl: { key: string; jwe: boolean }[], tables: Record<string, Routes>): string[] {
  const problems: string[] = [];
  const code = new Map<string, Routes[string]>();
  for (const [name, table] of Object.entries(tables)) {
    for (const [key, route] of Object.entries(table)) {
      if (code.has(key)) problems.push(`${key} is declared by more than one handler (${name})`);
      code.set(key, route);
    }
  }
  const inTemplate = new Set(tpl.map((r) => r.key));
  for (const key of code.keys()) if (!inTemplate.has(key)) problems.push(`${key} is in a handler but not in api.yaml`);
  for (const r of tpl) {
    const route = code.get(r.key);
    if (!route) problems.push(`${r.key} is in api.yaml but in no handler`);
    else if (r.jwe && route.auth === undefined) problems.push(`${r.key} uses JweAuthorizer but declares no auth`);
  }
  return problems;
}

/** Routes whose `flag` is not a declared flag (docs/design/feature-flags.md §4). */
export function undeclaredFlags(tables: Record<string, Routes>): string[] {
  const problems: string[] = [];
  for (const table of Object.values(tables)) {
    for (const [key, route] of Object.entries(table)) {
      const flag: unknown = route.flag;
      if (flag !== undefined && !isDeclaredFlag(flag)) problems.push(`${key} uses undeclared flag "${String(flag)}"`);
    }
  }
  return problems;
}

/** Flags that gate only site UI and have no API route (named here with the reason; T-086 log). */
const SITE_ONLY_FLAGS: readonly string[] = ['help']; // in-app help is static site content: Help links, panel, /help

/** Declared flags that no route names (docs/design/feature-flags.md §4), except the site-only ones. */
export function unusedFlags(tables: Record<string, Routes>): string[] {
  const used = new Set(Object.values(tables).flatMap((t) => Object.values(t).map((r) => r.flag)));
  return FLAG_NAMES.filter((f) => !used.has(f) && !SITE_ONLY_FLAGS.includes(f)).map((f) => `unused flag "${f}"`);
}

const tpl = templateRoutes(readFileSync(template, 'utf8'));

test('the template has routes to compare', () => {
  assert.ok(tpl.length >= 18, `found only ${tpl.length}`);
  assert.ok(tpl.some((r) => r.jwe));
});

test('api.yaml routes and handler route tables agree, and JWE routes declare auth', () => {
  assert.deepEqual(compare(tpl, handlerTables), []);
});

test('a route added to only one side fails', () => {
  const extraTemplate = [...tpl, { key: 'GET /api/new', jwe: false }];
  assert.deepEqual(compare(extraTemplate, handlerTables), ['GET /api/new is in api.yaml but in no handler']);
  const extraCode = { ...handlerTables, extra: { 'GET /api/other': { handle: () => ({ statusCode: 200 }) } } as Routes };
  assert.deepEqual(compare(tpl, extraCode), ['GET /api/other is in a handler but not in api.yaml']);
});

test('a JWE route without auth fails', () => {
  const noAuth = { ...profileRoutes, 'GET /api/profile': { handle: () => ({ statusCode: 200 }) } } as Routes;
  assert.deepEqual(compare(tpl, { ...handlerTables, profile: noAuth }), ['GET /api/profile uses JweAuthorizer but declares no auth']);
});

test('every route flag is a declared flag', () => {
  assert.deepEqual(undeclaredFlags(handlerTables), []);
});

test('a route naming an undeclared flag fails', () => {
  const bad = { 'GET /api/x': { flag: 'no-such-flag', handle: () => ({ statusCode: 200 }) } } as unknown as Routes;
  const ok = { 'GET /api/y': { flag: 'researchers', handle: () => ({ statusCode: 200 }) } } as Routes;
  assert.deepEqual(undeclaredFlags({ ...handlerTables, bad, ok }), ['GET /api/x uses undeclared flag "no-such-flag"']);
});

test('every declared flag is used by at least one route', () => {
  assert.deepEqual(unusedFlags(handlerTables), []);
});

test('a declared flag no route names fails as "unused flag"', () => {
  const without = { ...handlerTables, usageCollect: {}, 'usage-collect': {} };
  assert.deepEqual(unusedFlags(without), ['unused flag "usage-counting"']);
});

test('GET /api/features is public (no JWE authorizer) and GET /api/me is behind it', () => {
  assert.deepEqual(tpl.find((r) => r.key === 'GET /api/features'), { key: 'GET /api/features', jwe: false });
  assert.deepEqual(tpl.find((r) => r.key === 'GET /api/me'), { key: 'GET /api/me', jwe: true });
  assert.equal(profileRoutes['GET /api/features'].auth, undefined);
});
