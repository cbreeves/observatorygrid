// SPDX-License-Identifier: Apache-2.0
// Science requests seen by observers (docs/design/science-requests.md §6, §7, §2 decisions 2–3): search with the
// outcome of every published request for the caller's own train–site pairs, the request detail with a checklist
// per pair, commitments (commit, change, withdraw, list), the owner's view of commitments, and researcher details
// under the access rule of researcher-applications.md §9.1.
//
// Commitment items, pk REQ#<id>, sk COMMIT#<observerSub>: requestId, observerSub, displayName, trainId, siteId,
// summary (the train's capability summary for that site, a snapshot), location ({ lat, lon } rounded to 1°: the
// exact location is never stored here), window?, status (committed | needs-recheck | withdrawn), committedAt (the
// by-observer index key), updatedAt, recheckSince?, recheckChanges? (what the researcher changed since the observer
// committed, shared/requests/changes.ts: kept while `needs-recheck`, removed when it is settled or withdrawn),
// withdrawnAt?, responses (a count T-072 maintains).
//
// Exact site locations are decrypted in memory for evaluation only: never returned, logged, counted or stored.
import { GetCommand, PutCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { isCancelled, loadUser } from './applications.ts';
import { HttpError, json, type Result } from './http.ts';
import { openSiteLocation } from './kms.ts';
import type { Principal } from './middleware.ts';
import {
  COMMIT_PREFIX, DetailedError, expireIfDue, getRequest, ID, INDEXES, invalid, notFound, now, pkOf, plain,
  queryAll, withStatus, type Raw, type RequestsDeps, type StoredRequest,
} from './requests-store.ts';
import { count } from './usage.ts';
import { readPartition } from '../handlers/equipment.ts';
import { OBSERVER_FIELDS, type ApplicationForm } from '../../../shared/researcher-application.ts';
import { computeCapabilities, type CapabilitySummary, type Item, type Profile, type Site, type Train } from '../../../shared/equipment/index.ts';
import {
  evaluateRequest, rankRequests, SCIENCE_CASES, type MatchOutcome, type PairEvaluation, type PairInput, type RequestEvaluation,
  type RequestChange, type ScienceRequest, type TimeWindow,
} from '../../../shared/requests/index.ts';

/** What search shows instead of the researcher's name on a request the observer doesn't match (§7). */
export const UNMATCHED_RESEARCHER = 'a verified researcher';
/** An observer with no name in their profile. */
export const UNNAMED_OBSERVER = 'An observer';
export const COMMITMENT_STATUSES = ['committed', 'needs-recheck', 'withdrawn'] as const;
export type CommitmentStatus = (typeof COMMITMENT_STATUSES)[number];

const OUTCOMES: readonly MatchOutcome[] = ['match', 'match-if', 'no'];
const SEARCH_LIMITS = { text: 200, id: 64 } as const;
/** Train and site ids as the equipment API accepts them (EQUIPMENT_LIMITS.id). */
const EQUIPMENT_ID = /^[\w-]{1,64}$/;
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?Z$/;

export interface StoredCommitment {
  pk: string;
  sk: string;
  requestId: string;
  observerSub: string;
  displayName: string;
  trainId: string;
  siteId: string;
  summary: CapabilitySummary;
  location: { lat: number; lon: number };
  window?: TimeWindow;
  status: CommitmentStatus;
  committedAt: string;
  updatedAt: string;
  recheckSince?: string;
  recheckChanges?: RequestChange[];
  withdrawnAt?: string;
  responses: number;
}

/** A commitment the observer still holds (not withdrawn). */
const holds = (c: StoredCommitment | undefined): c is StoredCommitment => c !== undefined && c.status !== 'withdrawn';

// ------------------------------------------------------------ the caller's equipment

interface Equipment {
  trains: Train[];
  items: Item[];
  /** Sites whose location could be decrypted, with it (in memory only). */
  sites: Site[];
  profile: Profile;
}

/** The caller's trains, items, profile and sites, decrypting each location with the site-location context. */
async function loadEquipment(deps: RequestsDeps, sub: string): Promise<Equipment> {
  const part = await readPartition(deps.db, deps.equipmentTable, sub);
  const sites: Site[] = [];
  for (const s of part.sites.values()) {
    try {
      const location = await openSiteLocation(s.locationCiphertext, sub, deps.kms, deps.dataKeyId);
      sites.push({ ...s.data, location });
    } catch (err) {
      // That site is left out of matching. The log names the site and the reason only.
      console.error(JSON.stringify({ event: 'site-location-unavailable', site: s.data.id, reason: err instanceof Error ? err.message : 'error' }));
    }
  }
  return {
    trains: [...part.trains.values()].map((t) => t.data).sort((a, b) => a.id.localeCompare(b.id)),
    items: [...part.items.values()],
    sites: sites.sort((a, b) => a.id.localeCompare(b.id)),
    profile: part.profile,
  };
}

/** Every train–site pair (§5), optionally only those of one train. */
function pairsOf(eq: Equipment, trainId?: string): PairInput[] {
  const pairs: PairInput[] = [];
  for (const train of eq.trains) {
    if (trainId !== undefined && train.id !== trainId) continue;
    for (const site of eq.sites) pairs.push({ train, items: eq.items, site });
  }
  return pairs;
}

const asScience = (r: StoredRequest): ScienceRequest => ({ ...r.data, id: r.id, status: r.status, publishedAt: r.publishedAt });

function evaluate(deps: RequestsDeps, r: StoredRequest, eq: Equipment, pairs: PairInput[] = pairsOf(eq)): RequestEvaluation {
  return evaluateRequest(asScience(r), pairs, eq.profile, { now: deps.clock() });
}

// ------------------------------------------------------------ names and commitments

async function displayNameOf(deps: RequestsDeps, sub: string): Promise<string | undefined> {
  const out = (await deps.db.send(new GetCommand({ TableName: deps.profileTable, Key: { sub } }))) as { Item?: Raw };
  const name = [out.Item?.givenName, out.Item?.familyName].filter((n) => typeof n === 'string' && n.trim()).map((n) => String(n).trim()).join(' ');
  return name || undefined;
}

async function getCommitment(deps: RequestsDeps, id: string, sub: string): Promise<StoredCommitment | undefined> {
  const out = (await deps.db.send(
    new GetCommand({ TableName: deps.table, Key: { pk: pkOf(id), sk: COMMIT_PREFIX + sub }, ConsistentRead: true }),
  )) as { Item?: Raw };
  return out.Item as StoredCommitment | undefined;
}

async function commitmentsTo(deps: RequestsDeps, id: string): Promise<StoredCommitment[]> {
  return (await queryAll(deps, {
    KeyConditionExpression: 'pk = :pk AND begins_with(sk, :c)',
    ExpressionAttributeValues: { ':pk': pkOf(id), ':c': COMMIT_PREFIX },
    ConsistentRead: true,
  })) as unknown as StoredCommitment[];
}

/** Rounds to whole degrees (about 100 km): the only location a commitment keeps (§2 decision 3). */
export function roundLocation(site: Pick<Site, 'location'>): { lat: number; lon: number } {
  const r = (x: number) => Math.round(x) + 0; // + 0 turns -0 into 0
  let lon = r(site.location.longitude);
  if (lon === -180) lon = 180;
  return { lat: r(site.location.latitude), lon };
}

/** What the observer sees of their own commitment. */
function mineView(c: StoredCommitment): Raw {
  return plain({
    requestId: c.requestId, trainId: c.trainId, siteId: c.siteId, displayName: c.displayName, summary: c.summary,
    location: c.location, window: c.window, status: c.status, committedAt: c.committedAt, updatedAt: c.updatedAt,
    recheckSince: c.recheckSince, recheckChanges: c.recheckChanges, withdrawnAt: c.withdrawnAt, responses: c.responses,
  });
}

/** What the request's owner sees (§6, §2 decision 3): no sub, no train or site ids, the location rounded. */
function sharedView(c: StoredCommitment): Raw {
  return plain({
    displayName: c.displayName, summary: c.summary, location: c.location, window: c.window, status: c.status,
    committedAt: c.committedAt, updatedAt: c.updatedAt, recheckSince: c.recheckSince, responses: c.responses,
  });
}

// ------------------------------------------------------------ views of a request

/** The request as an observer sees it: what the researcher wrote for observers, and its state. */
function observerRequestView(r: StoredRequest): Raw {
  return plain({ ...r.data, id: r.id, status: r.status, publishedAt: r.publishedAt, changedAt: r.changedAt });
}

const pairView = (p: PairEvaluation): Raw => plain({ trainId: p.trainId, siteId: p.siteId, outcome: p.outcome, results: p.results });

function summaryView(r: StoredRequest): Raw {
  const d = r.data;
  return plain({
    id: r.id, title: d.title, scienceCase: d.scienceCase, summary: d.summary, program: d.program, credit: d.credit,
    priority: d.priority, observersWanted: d.observersWanted, reportBy: d.reportBy, time: d.time,
    targets: d.targets.map((t) => ({ name: t.name })), publishedAt: r.publishedAt, changedAt: r.changedAt,
  });
}

// ------------------------------------------------------------ search

interface SearchFilters {
  scienceCase?: string;
  outcome?: MatchOutcome;
  train?: string;
  text?: string;
}

function readFilters(query: Record<string, string | undefined> | undefined): SearchFilters {
  const q = query ?? {};
  const errors: Record<string, string> = {};
  const f: SearchFilters = {};
  if (q.scienceCase) {
    if ((SCIENCE_CASES as readonly string[]).includes(q.scienceCase)) f.scienceCase = q.scienceCase;
    else errors.scienceCase = 'invalid';
  }
  if (q.outcome) {
    if ((OUTCOMES as readonly string[]).includes(q.outcome)) f.outcome = q.outcome as MatchOutcome;
    else errors.outcome = 'invalid';
  }
  if (q.train) {
    if (EQUIPMENT_ID.test(q.train)) f.train = q.train;
    else errors.train = 'invalid';
  }
  if (q.text) {
    const text = q.text.trim();
    if (text.length > SEARCH_LIMITS.text) errors.text = 'too_long';
    else if (text) f.text = text.toLowerCase();
  }
  if (Object.keys(errors).length) throw invalid(errors);
  return f;
}

function matchesText(r: StoredRequest, text: string): boolean {
  const d = r.data;
  const haystack = [d.title, d.summary, d.program?.name ?? '', ...d.targets.map((t) => t.name)].join('\n').toLowerCase();
  return haystack.includes(text);
}

/**
 * Every published request (§6), with its outcome for the caller's pairs, ranked. The researcher's display name only
 * where the caller matches (§7); otherwise "a verified researcher". No location value is ever in the response.
 */
async function search(deps: RequestsDeps, principal: Principal, query: Record<string, string | undefined> | undefined): Promise<Result> {
  const filters = readFilters(query);
  const [published, eq] = await Promise.all([withStatus(deps, 'published'), loadEquipment(deps, principal.sub)]);
  const live = (await Promise.all(published.map((r) => expireIfDue(deps, r)))).filter((r) => r.status === 'published');
  const pairs = pairsOf(eq, filters.train);
  let entries = live
    .filter((r) => !filters.scienceCase || r.data.scienceCase === filters.scienceCase)
    .filter((r) => !filters.text || matchesText(r, filters.text))
    .map((r) => ({ stored: r, request: asScience(r), evaluation: evaluate(deps, r, eq, pairs) }));
  if (filters.outcome) entries = entries.filter((e) => e.evaluation.outcome === filters.outcome);
  const ranked = rankRequests(entries, deps.clock());

  // Names of the researchers whose requests the caller matches, one read per researcher.
  const names = new Map<string, string | undefined>();
  for (const e of ranked) {
    if (e.evaluation.outcome === 'match' && !names.has(e.stored.ownerSub)) names.set(e.stored.ownerSub, await displayNameOf(deps, e.stored.ownerSub));
  }
  const mine = new Map(
    (await committedBy(deps, principal.sub)).map((c) => [c.requestId, c.status] as const),
  );
  count('event', 'requests.searched');
  return json(200, {
    requests: ranked.map((e) => ({
      ...summaryView(e.stored),
      outcome: e.evaluation.outcome,
      matchingPairs: e.evaluation.pairs.filter((p) => p.outcome === 'match').map((p) => ({ trainId: p.trainId, siteId: p.siteId })),
      best: e.evaluation.best ? pairView(e.evaluation.best) : null,
      researcher: e.evaluation.outcome === 'match' ? (names.get(e.stored.ownerSub) ?? UNMATCHED_RESEARCHER) : UNMATCHED_RESEARCHER,
      commitment: mine.get(e.stored.id) ?? null,
    })),
    pairs: pairs.length,
  });
}

// ------------------------------------------------------------ detail

/**
 * The request for an observer: published, or one they have a commitment to (any status, for their history).
 * Anything else, including a malformed id, is 404.
 */
async function loadForObserver(deps: RequestsDeps, principal: Principal, id: string | undefined): Promise<{ r: StoredRequest; commitment?: StoredCommitment }> {
  if (!id || !ID.test(id)) throw notFound();
  const found = await getRequest(deps, id);
  if (!found) throw notFound();
  const r = await expireIfDue(deps, found);
  const commitment = await getCommitment(deps, id, principal.sub);
  if (r.status !== 'published' && !commitment) throw notFound();
  return { r, commitment };
}

export async function observerDetail(deps: RequestsDeps, principal: Principal, id: string | undefined): Promise<Result> {
  const { r, commitment } = await loadForObserver(deps, principal, id);
  const eq = await loadEquipment(deps, principal.sub);
  const evaluation = evaluate(deps, r, eq);
  const researcher = evaluation.outcome === 'match' ? ((await displayNameOf(deps, r.ownerSub)) ?? UNMATCHED_RESEARCHER) : UNMATCHED_RESEARCHER;
  return json(200, {
    request: observerRequestView(r),
    outcome: evaluation.outcome,
    pairs: evaluation.pairs.map(pairView),
    best: evaluation.best ? { trainId: evaluation.best.trainId, siteId: evaluation.best.siteId } : null,
    researcher,
    commitment: commitment ? mineView(commitment) : null,
  });
}

// ------------------------------------------------------------ commitments

interface CommitInput {
  trainId: string;
  siteId: string;
  window?: TimeWindow;
}

/** The span of the request's time (§3.3) a commitment's window must fall in: one window, or the whole period. */
function spans(r: StoredRequest): [number, number][] {
  const t = r.data.time;
  if (t.mode === 'windows') return t.windows.map((w) => [Date.parse(w.startUtc), Date.parse(w.endUtc)]);
  if (t.mode === 'campaign') return [[Date.parse(`${t.startDate}T00:00:00Z`), Date.parse(`${t.endDate}T00:00:00Z`) + 86_400_000]];
  return [[r.publishedAt ? Date.parse(r.publishedAt) : 0, Date.parse(t.untilUtc)]];
}

function readCommit(deps: RequestsDeps, r: StoredRequest, body: Raw): CommitInput {
  const errors: Record<string, string> = {};
  const id = (key: 'trainId' | 'siteId') => {
    const v = body[key];
    if (v === undefined || v === null || v === '') errors[key] = 'required';
    else if (typeof v !== 'string' || !EQUIPMENT_ID.test(v)) errors[key] = 'invalid';
    return typeof v === 'string' ? v : '';
  };
  const out: CommitInput = { trainId: id('trainId'), siteId: id('siteId') };
  const w = body.window;
  if (w !== undefined && w !== null) {
    const win = w as Raw;
    const start = typeof win.startUtc === 'string' && ISO_INSTANT.test(win.startUtc) ? Date.parse(win.startUtc) : NaN;
    const end = typeof win.endUtc === 'string' && ISO_INSTANT.test(win.endUtc) ? Date.parse(win.endUtc) : NaN;
    if (typeof w !== 'object' || Array.isArray(w) || Object.keys(win).some((k) => k !== 'startUtc' && k !== 'endUtc') || !Number.isFinite(start) || !Number.isFinite(end) || start >= end) {
      errors.window = 'invalid';
    } else if (end <= deps.clock() || !spans(r).some(([a, b]) => start >= a && end <= b)) {
      // In the past, or outside the request's windows or period.
      errors.window = 'outside';
    } else {
      out.window = { startUtc: new Date(start).toISOString(), endUtc: new Date(end).toISOString() };
    }
  }
  for (const k of Object.keys(body)) if (!['trainId', 'siteId', 'window'].includes(k)) errors[k] = 'unknown';
  if (Object.keys(errors).length) throw invalid(errors);
  return out;
}

/**
 * Re-evaluates the chosen pair server-side (§6) and refuses (409 with the reasons) unless every hard requirement
 * passes: a `no` or a `match-if` pair cannot be committed. Returns what the commitment shares.
 */
async function checkedPair(deps: RequestsDeps, principal: Principal, r: StoredRequest, input: CommitInput): Promise<{ summary: CapabilitySummary; location: { lat: number; lon: number } }> {
  const eq = await loadEquipment(deps, principal.sub);
  const train = eq.trains.find((t) => t.id === input.trainId);
  if (!train) throw invalid({ trainId: 'missing_item' });
  const site = eq.sites.find((s) => s.id === input.siteId);
  if (!site) throw invalid({ siteId: 'missing_item' });
  const pair: PairInput = { train, items: eq.items, site };
  const evaluation = evaluate(deps, r, eq, [pair]);
  const best = evaluation.best!;
  if (best.outcome !== 'match') {
    throw new DetailedError(
      409,
      'not_matching',
      best.outcome === 'no'
        ? 'This train and site do not meet the request.'
        : 'Some facts this request needs are not recorded for this train and site. Complete them first.',
      { outcome: best.outcome, reasons: best.results.filter((x) => x.strength === 'hard' && x.outcome !== 'pass') },
    );
  }
  return { summary: computeCapabilities(train, eq.items, site), location: roundLocation(site) };
}

const commitConflict = () => new HttpError(409, 'conflict', 'Your commitment changed meanwhile. Reload the request and try again.');
const notPublished = () => new HttpError(409, 'not_published', 'This request is no longer open for commitments.');

/** Loads the request for a commitment change: it must exist and be published. */
async function loadPublished(deps: RequestsDeps, id: string | undefined): Promise<StoredRequest> {
  if (!id || !ID.test(id)) throw notFound();
  const found = await getRequest(deps, id);
  if (!found) throw notFound();
  const r = await expireIfDue(deps, found);
  if (r.status !== 'published') throw notPublished();
  return r;
}

/** One commitment per observer per request (§6): a new one, or again after withdrawing. */
async function commit(deps: RequestsDeps, principal: Principal, id: string | undefined, body: Raw): Promise<Result> {
  const r = await loadPublished(deps, id);
  const input = readCommit(deps, r, body);
  const prev = await getCommitment(deps, r.id, principal.sub);
  if (prev && prev.status !== 'withdrawn') throw new HttpError(409, 'exists', 'You have already committed to this request. Change or withdraw that commitment instead.');
  const shared = await checkedPair(deps, principal, r, input);
  const iso = now(deps);
  const item: StoredCommitment = {
    pk: pkOf(r.id),
    sk: COMMIT_PREFIX + principal.sub,
    requestId: r.id,
    observerSub: principal.sub,
    displayName: (await displayNameOf(deps, principal.sub)) ?? UNNAMED_OBSERVER,
    trainId: input.trainId,
    siteId: input.siteId,
    ...shared,
    ...(input.window ? { window: input.window } : {}),
    status: 'committed',
    committedAt: iso,
    updatedAt: iso,
    // Responses submitted before a withdrawal still count (T-072 maintains this).
    responses: prev?.responses ?? 0,
  };
  try {
    await deps.db.send(
      new PutCommand({
        TableName: deps.table,
        Item: plain(item) as unknown as Raw,
        ...(prev
          ? {
              ConditionExpression: '#s = :withdrawn AND updatedAt = :prev',
              ExpressionAttributeNames: { '#s': 'status' },
              ExpressionAttributeValues: { ':withdrawn': 'withdrawn', ':prev': prev.updatedAt },
            }
          : { ConditionExpression: 'attribute_not_exists(pk)' }),
      }),
    );
  } catch (err) {
    if (isCancelled(err)) throw commitConflict();
    throw err;
  }
  count('event', 'requests.committed');
  return json(201, { commitment: mineView(item) });
}

/** Changes the train, site or window (re-evaluated), which also settles a needs-recheck. */
async function changeCommitment(deps: RequestsDeps, principal: Principal, id: string | undefined, body: Raw): Promise<Result> {
  const r = await loadPublished(deps, id);
  const input = readCommit(deps, r, body);
  const prev = await getCommitment(deps, r.id, principal.sub);
  if (!holds(prev)) throw new HttpError(404, 'not_found', 'You have no commitment to this request.');
  const shared = await checkedPair(deps, principal, r, input);
  const iso = now(deps);
  const { recheckSince: _settled, recheckChanges: _seen, window: _old, ...kept } = prev;
  const item: StoredCommitment = {
    ...kept,
    trainId: input.trainId,
    siteId: input.siteId,
    ...shared,
    ...(input.window ? { window: input.window } : {}),
    status: 'committed',
    updatedAt: iso,
  };
  try {
    await deps.db.send(
      new PutCommand({
        TableName: deps.table,
        Item: plain(item) as unknown as Raw,
        ConditionExpression: '#s = :prev AND updatedAt = :at',
        ExpressionAttributeNames: { '#s': 'status' },
        ExpressionAttributeValues: { ':prev': prev.status, ':at': prev.updatedAt },
      }),
    );
  } catch (err) {
    if (isCancelled(err)) throw commitConflict();
    throw err;
  }
  count('event', 'requests.commitment-changed');
  return json(200, { commitment: mineView(item) });
}

/** Withdrawing removes the commitment from the researcher's view; allowed whatever the request's state. */
async function withdraw(deps: RequestsDeps, principal: Principal, id: string | undefined): Promise<Result> {
  if (!id || !ID.test(id)) throw notFound();
  const prev = await getCommitment(deps, id, principal.sub);
  if (!holds(prev)) throw new HttpError(404, 'not_found', 'You have no commitment to this request.');
  const iso = now(deps);
  try {
    await deps.db.send(
      new UpdateCommand({
        TableName: deps.table,
        Key: { pk: prev.pk, sk: prev.sk },
        UpdateExpression: 'SET #s = :withdrawn, withdrawnAt = :at, updatedAt = :at REMOVE recheckSince, recheckChanges',
        ConditionExpression: '#s = :prev AND updatedAt = :was',
        ExpressionAttributeNames: { '#s': 'status' },
        ExpressionAttributeValues: { ':withdrawn': 'withdrawn', ':at': iso, ':prev': prev.status, ':was': prev.updatedAt },
      }),
    );
  } catch (err) {
    if (isCancelled(err)) throw commitConflict();
    throw err;
  }
  count('event', 'requests.withdrawn');
  const { recheckSince: _gone, recheckChanges: _gone2, ...rest } = prev;
  return json(200, { commitment: mineView({ ...rest, status: 'withdrawn', withdrawnAt: iso, updatedAt: iso }) });
}

async function committedBy(deps: RequestsDeps, sub: string): Promise<StoredCommitment[]> {
  const rows = await queryAll(deps, {
    IndexName: INDEXES.observer,
    KeyConditionExpression: '#o = :sub',
    ExpressionAttributeNames: { '#o': 'observerSub' },
    ExpressionAttributeValues: { ':sub': sub },
    ScanIndexForward: false,
  });
  return rows.filter((row) => String(row.sk).startsWith(COMMIT_PREFIX)) as unknown as StoredCommitment[];
}

/** "My commitments" (by-observer), newest first, each with its request's title and state. */
async function listCommitted(deps: RequestsDeps, principal: Principal): Promise<Result> {
  const mine = await committedBy(deps, principal.sub);
  const out: Raw[] = [];
  for (const c of mine) {
    const found = await getRequest(deps, c.requestId);
    if (!found) continue; // deleted meanwhile (erasure deletes its commitments too)
    const r = await expireIfDue(deps, found);
    out.push({ ...mineView(c), request: { id: r.id, title: r.data.title, scienceCase: r.data.scienceCase, status: r.status, changedAt: r.changedAt ?? null } });
  }
  return json(200, { commitments: out });
}

// ------------------------------------------------------------ the owner's view

/** How many observers hold a commitment to the request (withdrawn ones don't count). Counted on read. */
export async function commitmentCount(deps: RequestsDeps, id: string): Promise<number> {
  return (await commitmentsTo(deps, id)).filter(holds).length;
}

/** A user's display name from their profile, if they have one. */
export { displayNameOf };

/** The commitments to a request, for its owner only (§6): withdrawn ones are no longer shared. */
export async function ownerCommitments(deps: RequestsDeps, r: StoredRequest): Promise<Result> {
  const all = await commitmentsTo(deps, r.id);
  const shown = all.filter(holds).sort((a, b) => a.committedAt.localeCompare(b.committedAt) || a.sk.localeCompare(b.sk));
  return json(200, { commitments: shown.map(sharedView), observersWanted: r.data.observersWanted });
}

// ------------------------------------------------------------ researcher details (§7; researcher-applications.md §9.1)

/** The owner's latest approved application, if any. */
async function approvedForm(deps: RequestsDeps, sub: string): Promise<ApplicationForm | undefined> {
  const { apps } = await loadUser(deps.db, deps.applicationsTable, sub);
  const approved = apps.filter((a) => a.status === 'approved').sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  return approved?.form;
}

/**
 * The 👁 fields of the owner's approved application, only to an observer who matches the request now (recomputed
 * on every call), and only while it is published or they hold a commitment to it. Not visible: 404; visible but
 * not matched: 403. Nothing here is cached or listed.
 */
async function researcherDetails(deps: RequestsDeps, principal: Principal, id: string | undefined): Promise<Result> {
  if (!id || !ID.test(id)) throw notFound();
  const found = await getRequest(deps, id);
  if (!found) throw notFound();
  const r = await expireIfDue(deps, found);
  if (r.status !== 'published' && !holds(await getCommitment(deps, id, principal.sub))) throw notFound();
  const evaluation = evaluate(deps, r, await loadEquipment(deps, principal.sub));
  if (evaluation.outcome !== 'match') {
    throw new HttpError(403, 'not_matched', 'Researcher details are shown only to observers who match this request.');
  }
  const form = await approvedForm(deps, r.ownerSub);
  if (!form) throw new HttpError(404, 'not_found', 'No researcher details are available for this request.');
  const fields: Raw = {};
  for (const k of OBSERVER_FIELDS) if (form[k] !== undefined) fields[k] = form[k];
  count('event', 'requests.researcher-viewed');
  return json(200, { researcher: { displayName: (await displayNameOf(deps, r.ownerSub)) ?? UNMATCHED_RESEARCHER, ...fields } });
}

// ------------------------------------------------------------ handlers for the route table

export const observerHandlers = {
  search,
  detail: observerDetail,
  commit,
  change: changeCommitment,
  withdraw,
  committed: listCommitted,
  researcher: researcherDetails,
};
