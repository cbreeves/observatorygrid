// SPDX-License-Identifier: Apache-2.0
// Observers' equipment (docs/design/equipment.md §6, §7): inventory items, imaging trains, sites and the
// observer profile, in EquipmentTable under USER#<sub>. Reached only through the JWE authorizer; every
// route needs the `observer` permission and the `observers` flag. Keys come from the principal only, so
// one observer can never reach another's records.
//
// Items: ITEM#<id>, TRAIN#<id>, SITE#<id> hold the validated record in `data` (a train also its computed
// `summary`; a site its location only as `locationCiphertext`, encrypted with the data key under the
// context { purpose: 'site-location', sub }). PROFILE holds the observer profile in `data` and `rev`, the
// partition's revision: every write checks and bumps it in the same transaction, so each write is
// decided against an up-to-date view of the whole partition (limits, references, train summaries).
//
// Exact locations are never logged, never counted and never put in an error body.
import { QueryCommand, TransactWriteCommand, type QueryCommandInput } from '@aws-sdk/lib-dynamodb';
import { isCancelled } from '../lib/applications.ts';
import type { DocClient } from '../lib/authz.ts';
import { config } from '../lib/config.ts';
import { HttpError, json, type Result } from '../lib/http.ts';
import { kmsClient, openSiteLocation, sealSiteLocation, type KmsSender, type SiteLocation } from '../lib/kms.ts';
import { api, type Principal, type Routes } from '../lib/middleware.ts';
import { ddb } from '../lib/sessions.ts';
import {
  computeCapabilities,
  EQUIPMENT_LIMITS,
  type CapabilitySummary,
  type FieldErrors,
  type Item,
  type Profile,
  type Site,
  type Train,
  validateItem,
  validateProfile,
  validateSite,
  validateTrain,
} from '../../../shared/equipment/index.ts';

export interface EquipmentDeps {
  db: DocClient;
  table: string;
  kms: KmsSender;
  dataKeyId: string;
  /** Milliseconds; Date.now in production. */
  clock: () => number;
}

type Raw = Record<string, unknown>;

/** A site as stored: everything but the location, which is only ever held encrypted. */
export type StoredSite = Omit<Site, 'location'>;

export interface StoredTrain {
  data: Train;
  summary: CapabilitySummary;
}

export interface Partition {
  items: Map<string, Item>;
  trains: Map<string, StoredTrain>;
  sites: Map<string, { data: StoredSite; locationCiphertext: string }>;
  profile: Profile;
  /** The partition revision, undefined before the first write. */
  rev: number | undefined;
}

const PROFILE_SK = 'PROFILE';
const PREFIX = { item: 'ITEM#', train: 'TRAIN#', site: 'SITE#' } as const;
const pkOf = (sub: string) => `USER#${sub}`;

// ------------------------------------------------------------ errors

/** An HttpError whose response carries extra fields (field errors, the trains in the way). */
class DetailedError extends HttpError {
  readonly detail: Raw;
  constructor(status: number, code: string, message: string, detail: Raw) {
    super(status, code, message);
    this.detail = detail;
  }
}

/** Field error codes only, never the values sent: a location is never echoed. */
const invalid = (errors: FieldErrors) => new DetailedError(400, 'invalid', 'Some fields need attention.', { fields: errors });

const conflict = () => new HttpError(409, 'conflict', 'Your equipment changed meanwhile. Reload the page and try again.');

const notFound = (what: string) => new HttpError(404, 'not_found', `No such ${what}.`);

const trainList = (trains: Iterable<StoredTrain>) => [...trains].map((t) => ({ id: t.data.id, name: t.data.name }));

// ------------------------------------------------------------ reads

const load = (deps: EquipmentDeps, sub: string): Promise<Partition> => readPartition(deps.db, deps.table, sub);

/** One observer's whole partition, strongly consistent. Also used by the requests function (read-only). */
export async function readPartition(db: DocClient, table: string, sub: string): Promise<Partition> {
  const part: Partition = { items: new Map(), trains: new Map(), sites: new Map(), profile: {}, rev: undefined };
  let start: Raw | undefined;
  do {
    const input: QueryCommandInput = {
      TableName: table,
      KeyConditionExpression: 'pk = :pk',
      ExpressionAttributeValues: { ':pk': pkOf(sub) },
      ConsistentRead: true,
      ExclusiveStartKey: start,
    };
    const page = (await db.send(new QueryCommand(input))) as { Items?: Raw[]; LastEvaluatedKey?: Raw };
    for (const row of page.Items ?? []) {
      const sk = String(row.sk);
      if (sk === PROFILE_SK) {
        part.profile = (row.data as Profile | undefined) ?? {};
        part.rev = typeof row.rev === 'number' ? row.rev : undefined;
      } else if (sk.startsWith(PREFIX.item)) {
        part.items.set(sk.slice(PREFIX.item.length), row.data as Item);
      } else if (sk.startsWith(PREFIX.train)) {
        part.trains.set(sk.slice(PREFIX.train.length), { data: row.data as Train, summary: row.summary as CapabilitySummary });
      } else if (sk.startsWith(PREFIX.site)) {
        part.sites.set(sk.slice(PREFIX.site.length), { data: row.data as StoredSite, locationCiphertext: String(row.locationCiphertext) });
      }
    }
    start = page.LastEvaluatedKey;
  } while (start);
  return part;
}

/**
 * The capability summary uses a site's sky and seeing, never its location, so stored sites (which have
 * none in the clear) stand in for full ones. A future use of the location there fails loudly, as
 * `location` is absent.
 */
const sitesForSummary = (part: Partition): Site[] => [...part.sites.values()].map((s) => s.data as Site);

function summarise(train: Train, items: readonly Item[], part: Partition): CapabilitySummary {
  const site = train.siteId === undefined ? undefined : part.sites.get(train.siteId)?.data;
  return computeCapabilities(train, items, site as Site | undefined);
}

const byId = <T extends { id: string }>(a: T, b: T) => a.id.localeCompare(b.id);

async function getAll(deps: EquipmentDeps, principal: Principal): Promise<Result> {
  const part = await load(deps, principal.sub);
  const sites = await Promise.all(
    [...part.sites.values()].map(async (s) => {
      try {
        const location = await openSiteLocation(s.locationCiphertext, principal.sub, deps.kms, deps.dataKeyId);
        return { ...s.data, location };
      } catch (err) {
        // The site is still listed, without a location. The log names the site and the reason only.
        console.error(JSON.stringify({ event: 'site-location-unavailable', site: s.data.id, reason: err instanceof Error ? err.message : 'error' }));
        return { ...s.data, location: null, locationUnavailable: true };
      }
    }),
  );
  return json(200, {
    items: [...part.items.values()].sort(byId),
    trains: [...part.trains.values()].map((t) => ({ ...t.data, summary: t.summary })).sort(byId),
    sites: sites.sort(byId),
    profile: part.profile,
    limits: { items: EQUIPMENT_LIMITS.items, trains: EQUIPMENT_LIMITS.trains, sites: EQUIPMENT_LIMITS.sites },
  });
}

// ------------------------------------------------------------ writes

/** The id comes from the path; a body that names a different one is refused. */
function withPathId(body: Raw, id: string | undefined): Raw {
  if (!id) throw new HttpError(400, 'invalid', 'An id is required.');
  if (body.id !== undefined && body.id !== id) throw invalid({ id: 'invalid' });
  return { ...body, id };
}

/** Removes undefined values (the document client refuses them) and anything that isn't plain data. */
const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

type Op = Raw;

/** Writes `ops` together with the revision bump; a concurrent write anywhere in the partition cancels it. */
async function commit(deps: EquipmentDeps, sub: string, part: Partition, ops: Op[], profile?: Profile): Promise<void> {
  const at = new Date(deps.clock()).toISOString();
  const next = (part.rev ?? 0) + 1;
  const condition = part.rev === undefined ? 'attribute_not_exists(#rev)' : '#rev = :rev';
  const expected = part.rev === undefined ? {} : { ':rev': part.rev };
  const revision: Op = profile
    ? {
        Put: {
          TableName: deps.table,
          Item: { pk: pkOf(sub), sk: PROFILE_SK, data: plain(profile), rev: next, updatedAt: at },
          ConditionExpression: condition,
          ExpressionAttributeNames: { '#rev': 'rev' },
          ...(part.rev === undefined ? {} : { ExpressionAttributeValues: expected }),
        },
      }
    : {
        Update: {
          TableName: deps.table,
          Key: { pk: pkOf(sub), sk: PROFILE_SK },
          UpdateExpression: 'SET #rev = :next',
          ConditionExpression: condition,
          ExpressionAttributeNames: { '#rev': 'rev' },
          ExpressionAttributeValues: { ...expected, ':next': next },
        },
      };
  try {
    await deps.db.send(new TransactWriteCommand({ TransactItems: [revision, ...ops] as never }));
  } catch (err) {
    if (isCancelled(err)) throw conflict();
    throw err;
  }
}

const put = (deps: EquipmentDeps, sub: string, sk: string, fields: Raw, at: string): Op => ({
  Put: { TableName: deps.table, Item: { pk: pkOf(sub), sk, ...plain(fields), updatedAt: at } },
});
const del = (deps: EquipmentDeps, sub: string, sk: string): Op => ({ Delete: { TableName: deps.table, Key: { pk: pkOf(sub), sk } } });

const now = (deps: EquipmentDeps) => new Date(deps.clock()).toISOString();

/** Trains that refer to an item, in any slot. */
function trainsUsingItem(part: Partition, itemId: string): StoredTrain[] {
  return [...part.trains.values()].filter((t) => {
    const d = t.data;
    const refs = [d.mountId, d.opticsId, d.correctorId, d.cameraId, d.wheelId, d.filterId, d.guiderId, d.guideCameraId, d.focuserId, d.timingId, d.spectrographId];
    return refs.includes(itemId) || Object.values(d.wheelSlots ?? {}).includes(itemId);
  });
}

const trainsUsingSite = (part: Partition, siteId: string) => [...part.trains.values()].filter((t) => t.data.siteId === siteId);

// ---- items

async function writeItem(deps: EquipmentDeps, principal: Principal, id: string | undefined, body: Raw, create: boolean): Promise<Result> {
  const result = validateItem(withPathId(body, id));
  if (!result.ok) throw invalid(result.errors);
  const item = result.value;
  const part = await load(deps, principal.sub);
  const exists = part.items.has(item.id);
  if (create && exists) throw new HttpError(409, 'exists', 'An item with this id already exists.');
  if (!create && !exists) throw notFound('item');
  if (create && part.items.size >= EQUIPMENT_LIMITS.items) {
    throw new HttpError(409, 'limit', `You can record at most ${EQUIPMENT_LIMITS.items} items.`);
  }

  // Every train that uses the item must still be valid with the new version, and gets a new summary.
  part.items.set(item.id, item);
  const items = [...part.items.values()];
  const sites = sitesForSummary(part);
  const updated: StoredTrain[] = [];
  const broken: { id: string; name: string; fields: FieldErrors }[] = [];
  for (const t of create ? [] : trainsUsingItem(part, item.id)) {
    const check = validateTrain(t.data, items, sites);
    if (!check.ok) broken.push({ id: t.data.id, name: t.data.name, fields: check.errors });
    else updated.push({ data: check.value, summary: summarise(check.value, items, part) });
  }
  if (broken.length) {
    throw new DetailedError(409, 'breaks_trains', 'This change would leave some imaging trains invalid. Change those trains first.', { trains: broken });
  }

  const at = now(deps);
  await commit(deps, principal.sub, part, [
    put(deps, principal.sub, PREFIX.item + item.id, { data: item }, at),
    ...updated.map((t) => put(deps, principal.sub, PREFIX.train + t.data.id, { data: t.data, summary: t.summary }, at)),
  ]);
  return json(create ? 201 : 200, { item, trains: updated.map((t) => ({ ...t.data, summary: t.summary })) });
}

async function deleteItem(deps: EquipmentDeps, principal: Principal, id: string | undefined): Promise<Result> {
  const part = await load(deps, principal.sub);
  if (!id || !part.items.has(id)) throw notFound('item');
  const users = trainsUsingItem(part, id);
  if (users.length) {
    throw new DetailedError(409, 'in_use', 'This item is used by imaging trains. Remove it from them first.', { trains: trainList(users) });
  }
  await commit(deps, principal.sub, part, [del(deps, principal.sub, PREFIX.item + id)]);
  return json(200, { deleted: true });
}

// ---- trains

async function writeTrain(deps: EquipmentDeps, principal: Principal, id: string | undefined, body: Raw, create: boolean): Promise<Result> {
  const input = withPathId(body, id);
  const part = await load(deps, principal.sub);
  const items = [...part.items.values()];
  const result = validateTrain(input, items, sitesForSummary(part));
  if (!result.ok) throw invalid(result.errors);
  const train = result.value;
  const exists = part.trains.has(train.id);
  if (create && exists) throw new HttpError(409, 'exists', 'A train with this id already exists.');
  if (!create && !exists) throw notFound('train');
  if (create && part.trains.size >= EQUIPMENT_LIMITS.trains) {
    throw new HttpError(409, 'limit', `You can record at most ${EQUIPMENT_LIMITS.trains} imaging trains.`);
  }
  const summary = summarise(train, items, part);
  await commit(deps, principal.sub, part, [put(deps, principal.sub, PREFIX.train + train.id, { data: train, summary }, now(deps))]);
  return json(create ? 201 : 200, { train: { ...train, summary } });
}

async function deleteTrain(deps: EquipmentDeps, principal: Principal, id: string | undefined): Promise<Result> {
  const part = await load(deps, principal.sub);
  if (!id || !part.trains.has(id)) throw notFound('train');
  await commit(deps, principal.sub, part, [del(deps, principal.sub, PREFIX.train + id)]);
  return json(200, { deleted: true });
}

// ---- sites

async function writeSite(deps: EquipmentDeps, principal: Principal, id: string | undefined, body: Raw, create: boolean): Promise<Result> {
  const result = validateSite(withPathId(body, id));
  if (!result.ok) throw invalid(result.errors);
  const { location, ...rest } = result.value;
  const site: StoredSite = rest;
  const part = await load(deps, principal.sub);
  const exists = part.sites.has(site.id);
  if (create && exists) throw new HttpError(409, 'exists', 'A site with this id already exists.');
  if (!create && !exists) throw notFound('site');
  if (create && part.sites.size >= EQUIPMENT_LIMITS.sites) {
    throw new HttpError(409, 'limit', `You can record at most ${EQUIPMENT_LIMITS.sites} sites.`);
  }

  const locationCiphertext = await sealSiteLocation(location, principal.sub, deps.kms, deps.dataKeyId);
  // The trains whose default site this is: their sampling and limiting magnitude depend on its sky and seeing.
  part.sites.set(site.id, { data: site, locationCiphertext });
  const items = [...part.items.values()];
  const updated = (create ? [] : trainsUsingSite(part, site.id)).map((t) => ({ data: t.data, summary: summarise(t.data, items, part) }));

  const at = now(deps);
  await commit(deps, principal.sub, part, [
    put(deps, principal.sub, PREFIX.site + site.id, { data: site, locationCiphertext }, at),
    ...updated.map((t) => put(deps, principal.sub, PREFIX.train + t.data.id, { data: t.data, summary: t.summary }, at)),
  ]);
  // The location the owner just sent, not a decrypted copy.
  return json(create ? 201 : 200, { site: { ...site, location: location satisfies SiteLocation }, trains: updated.map((t) => ({ ...t.data, summary: t.summary })) });
}

async function deleteSite(deps: EquipmentDeps, principal: Principal, id: string | undefined): Promise<Result> {
  const part = await load(deps, principal.sub);
  if (!id || !part.sites.has(id)) throw notFound('site');
  const users = trainsUsingSite(part, id);
  if (users.length) {
    throw new DetailedError(409, 'in_use', 'This site is the default site of imaging trains. Change those trains first.', { trains: trainList(users) });
  }
  await commit(deps, principal.sub, part, [del(deps, principal.sub, PREFIX.site + id)]);
  return json(200, { deleted: true });
}

// ---- profile

async function putProfile(deps: EquipmentDeps, principal: Principal, body: Raw): Promise<Result> {
  const result = validateProfile(body);
  if (!result.ok) throw invalid(result.errors);
  const part = await load(deps, principal.sub);
  await commit(deps, principal.sub, part, [], result.value);
  return json(200, { profile: result.value });
}

// ------------------------------------------------------------ routes

/** Errors with extra fields keep them in the body. */
async function detailed(fn: () => Promise<Result>): Promise<Result> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof DetailedError) return json(err.status, { error: err.code, message: err.message, ...err.detail });
    throw err;
  }
}

const pathId = (event: { pathParameters?: Record<string, string | undefined> }) => event.pathParameters?.id;

export function equipmentRoutes(deps: () => EquipmentDeps): Routes {
  return {
    'GET /api/equipment': { auth: 'observer', flag: 'observers', handle: ({ principal }) => getAll(deps(), principal) },
    'POST /api/equipment/items/{id}': { auth: 'observer', flag: 'observers', handle: ({ principal, event, body }) => detailed(() => writeItem(deps(), principal, pathId(event), body, true)) },
    'PUT /api/equipment/items/{id}': { auth: 'observer', flag: 'observers', handle: ({ principal, event, body }) => detailed(() => writeItem(deps(), principal, pathId(event), body, false)) },
    'DELETE /api/equipment/items/{id}': { auth: 'observer', flag: 'observers', body: false, handle: ({ principal, event }) => detailed(() => deleteItem(deps(), principal, pathId(event))) },
    'POST /api/equipment/trains/{id}': { auth: 'observer', flag: 'observers', handle: ({ principal, event, body }) => detailed(() => writeTrain(deps(), principal, pathId(event), body, true)) },
    'PUT /api/equipment/trains/{id}': { auth: 'observer', flag: 'observers', handle: ({ principal, event, body }) => detailed(() => writeTrain(deps(), principal, pathId(event), body, false)) },
    'DELETE /api/equipment/trains/{id}': { auth: 'observer', flag: 'observers', body: false, handle: ({ principal, event }) => detailed(() => deleteTrain(deps(), principal, pathId(event))) },
    'POST /api/equipment/sites/{id}': { auth: 'observer', flag: 'observers', handle: ({ principal, event, body }) => detailed(() => writeSite(deps(), principal, pathId(event), body, true)) },
    'PUT /api/equipment/sites/{id}': { auth: 'observer', flag: 'observers', handle: ({ principal, event, body }) => detailed(() => writeSite(deps(), principal, pathId(event), body, false)) },
    'DELETE /api/equipment/sites/{id}': { auth: 'observer', flag: 'observers', body: false, handle: ({ principal, event }) => detailed(() => deleteSite(deps(), principal, pathId(event))) },
    'PUT /api/equipment/profile': { auth: 'observer', flag: 'observers', handle: ({ principal, body }) => detailed(() => putProfile(deps(), principal, body)) },
  };
}

export function createHandler(deps: () => EquipmentDeps) {
  return api(equipmentRoutes(deps));
}

// ------------------------------------------------------------ wiring

let production: EquipmentDeps | undefined;

function productionDeps(): EquipmentDeps {
  production ??= { db: ddb, table: config.equipmentTable, kms: kmsClient, dataKeyId: config.dataKeyId, clock: Date.now };
  return production;
}

export const routes = equipmentRoutes(productionDeps);
export const handler = api(routes);
