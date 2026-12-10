// SPDX-License-Identifier: Apache-2.0
// Comparison stars stored with a published request (docs/design/photometry.md §2 decision 3, §3; spike T-102).
// NOT WIRED IN: nothing calls this module yet. AAVSO's terms for VSP and its sequences could not be confirmed
// (analysis/THIRD-PARTY.md "Comparison-star sources"), so no source is usable until the human records them; then
// the requests handler calls refreshComparisons on publish and edit, and the daily sweep with `sweep`.
// The analysis network has no internet, so the requests API fetches each target's comparison sequence from the
// AAVSO Variable Star Plotter (VSP) when a photometry request is published or edited, and the daily sweep fills
// in what is missing or stale. The analysis task reads the items from RequestsTable.
//
// RequestsTable, pk REQ#<id>, sk COMP#<targetIndex> (zero-padded to 2 digits, targets are 1–50):
//   source       'aavso-vsp'
//   state        'ok' (stars found), 'none' (the source has no sequence there), 'failed' (try again later)
//   target       { raDeg, decDeg } the position asked for; the item is stale once the target moves
//   query        { fovArcmin, maglimit } the bounds asked for
//   chartId      VSP's chart id (cite it with the magnitudes)
//   stars        [{ auid, label, raDeg, decDeg, bands: [{ band, mag, err? }], comments? }], brightest first, ≤ starsMax
//   fetchedAt    ISO instant of the last attempt
//   attempts     failed attempts since the last success
//
// Network: the Lambda functions run outside a VPC, so nothing at the network layer limits where they connect.
// This module is the only outbound path: it builds every URL from one fixed origin, refuses redirects, bounds the
// time and the size of each response, and sends nothing about the request but the target's position and limits.
import { DeleteCommand, PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import type { DocClient } from './authz.ts';
import { needsComparisonStars, type ComparisonSourceId } from '../../../shared/photometry/comparison-sources.ts';
import type { RequestInput, Target } from '../../../shared/requests/index.ts';

export const COMP_PREFIX = 'COMP#';
export const compSk = (index: number) => `${COMP_PREFIX}${String(index).padStart(2, '0')}`;

/** The only host this module talks to (AAVSO's VSP API; app.aavso.org answers 301 to it, and redirects are refused). */
export const VSP_ORIGIN = 'https://apps.aavso.org';
export const VSP_PATH = '/vsp/api/chart/';

export const COMPARISON_LIMITS = {
  /** VSP chart field (arcmin): a 1° chart covers the fields our observers image (0.2°–5° are solved, most < 1°). */
  fovArcmin: 60,
  /** Faintest comparison magnitude: the target's faintest magnitude plus this, within [min, max]. */
  magBelowTarget: 2,
  maglimitDefault: 15,
  maglimitMin: 9,
  maglimitMax: 17,
  /** Stars kept per target (an ensemble uses at most 20; §3). */
  starsMax: 100,
  /** Per call. */
  timeoutMs: 4_000,
  /** Largest accepted response body. */
  bodyBytes: 512 * 1024,
  /** Time a publish or an edit may spend fetching; the daily sweep fills in the rest. */
  requestBudgetMs: 5_000,
  /** Time the daily sweep may spend fetching, across all requests. */
  sweepBudgetMs: 20_000,
  /** A sequence older than this is fetched again by the sweep (AAVSO revises sequences). */
  refreshDays: 30,
  /** A failed fetch is retried by the sweep at most this many times in a row. */
  attemptsMax: 5,
} as const;

const DAY_MS = 86_400_000;

export interface ComparisonStar {
  /** AAVSO Unique Identifier, e.g. "000-BBC-123". */
  auid: string;
  /** The chart label (the V magnitude ×10 without the point, by AAVSO's convention). */
  label: string;
  raDeg: number;
  decDeg: number;
  bands: { band: string; mag: number; err?: number }[];
  comments?: string;
}

export type ComparisonState = 'ok' | 'none' | 'failed';

export interface ComparisonItem {
  pk: string;
  sk: string;
  source: ComparisonSourceId;
  state: ComparisonState;
  target: { raDeg: number; decDeg: number };
  query: { fovArcmin: number; maglimit: number };
  chartId?: string;
  stars: ComparisonStar[];
  fetchedAt: string;
  attempts: number;
}

/** `fetch`, injected so tests never reach the network. */
export type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

export interface ComparisonDeps {
  db: DocClient;
  table: string;
  fetcher: Fetcher;
  /** Milliseconds; Date.now in production. */
  clock: () => number;
}

// ------------------------------------------------------------ the query

/** The faintest magnitude asked for: ±2 mag around the target is what the ensemble uses (§3). */
export function maglimitFor(target: Pick<Target, 'magMin' | 'magMax'>): number {
  const faintest = target.magMax ?? target.magMin;
  const L = COMPARISON_LIMITS;
  if (faintest === undefined) return L.maglimitDefault;
  return Math.min(L.maglimitMax, Math.max(L.maglimitMin, Math.ceil((faintest + L.magBelowTarget) * 10) / 10));
}

export function queryFor(target: Target): ComparisonItem['query'] {
  return { fovArcmin: COMPARISON_LIMITS.fovArcmin, maglimit: maglimitFor(target) };
}

/** The VSP API call for a position (decimal degrees, which VSP accepts) and limits. */
export function vspUrl(target: Pick<Target, 'raDeg' | 'decDeg'>, query: ComparisonItem['query']): string {
  const url = new URL(VSP_PATH, VSP_ORIGIN);
  url.searchParams.set('format', 'json');
  url.searchParams.set('ra', target.raDeg.toFixed(5));
  url.searchParams.set('dec', target.decDeg.toFixed(5));
  url.searchParams.set('fov', String(query.fovArcmin));
  url.searchParams.set('maglimit', String(query.maglimit));
  return url.toString();
}

// ------------------------------------------------------------ the response

type Raw = Record<string, unknown>;

/** "hh:mm:ss.s" (hours) or "±dd:mm:ss.s" (degrees), or a number already in degrees. */
export function sexagesimal(value: unknown, hours: boolean): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value !== 'string') return undefined;
  const m = /^\s*([+-]?)(\d{1,3})[: ](\d{1,2})[: ](\d{1,2}(?:\.\d+)?)\s*$/.exec(value);
  if (!m) {
    const n = Number(value);
    return value.trim() && Number.isFinite(n) ? n : undefined;
  }
  const [h, mi, s] = [Number(m[2]), Number(m[3]), Number(m[4])];
  if (mi >= 60 || s >= 60) return undefined;
  const abs = (h + mi / 60 + s / 3600) * (hours ? 15 : 1);
  return m[1] === '-' ? -abs : abs;
}

const text = (v: unknown, max: number): string | undefined =>
  typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max) || undefined : undefined;
const finite = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

function parseStar(raw: unknown): ComparisonStar | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const r = raw as Raw;
  const raDeg = sexagesimal(r.ra, true);
  const decDeg = sexagesimal(r.dec, false);
  if (raDeg === undefined || decDeg === undefined || raDeg < 0 || raDeg >= 360 || Math.abs(decDeg) > 90) return undefined;
  const bands: ComparisonStar['bands'] = [];
  for (const b of Array.isArray(r.bands) ? r.bands : []) {
    if (typeof b !== 'object' || b === null) continue;
    const band = text((b as Raw).band, 16);
    const mag = finite((b as Raw).mag);
    if (!band || mag === undefined || mag < -2 || mag > 30) continue;
    const err = finite((b as Raw).error);
    bands.push(err !== undefined && err >= 0 && err < 10 ? { band, mag, err } : { band, mag });
  }
  if (!bands.length) return undefined;
  const comments = text(r.comments, 500);
  return { auid: text(r.auid, 32) ?? '', label: text(r.label, 32) ?? '', raDeg, decDeg, bands, ...(comments ? { comments } : {}) };
}

const brightness = (s: ComparisonStar) => s.bands.find((b) => b.band === 'V')?.mag ?? s.bands[0].mag;

/** VSP's JSON: `chartid` and `photometry` (the comparison sequence). Malformed stars are skipped. */
export function parseVsp(body: unknown): { chartId?: string; stars: ComparisonStar[] } {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) throw new Error('VSP answer is not an object');
  const b = body as Raw;
  if (b.photometry !== undefined && b.photometry !== null && !Array.isArray(b.photometry)) throw new Error('VSP photometry is not a list');
  const stars = ((b.photometry as unknown[] | null | undefined) ?? [])
    .map(parseStar)
    .filter((s): s is ComparisonStar => s !== undefined)
    .sort((x, y) => brightness(x) - brightness(y))
    .slice(0, COMPARISON_LIMITS.starsMax);
  const chartId = text(b.chartid, 32);
  return { ...(chartId ? { chartId } : {}), stars };
}

async function readBounded(response: Response, max: number): Promise<string> {
  const declared = Number(response.headers.get('content-length') ?? NaN);
  if (declared > max) throw new Error('VSP answer too large');
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      throw new Error('VSP answer too large');
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.byteLength;
  }
  return new TextDecoder().decode(all);
}

/** One VSP call. Throws on any failure (network, timeout, status, size, format); `none` is a valid answer. */
export async function fetchVsp(
  fetcher: Fetcher,
  target: Pick<Target, 'raDeg' | 'decDeg'>,
  query: ComparisonItem['query'],
  timeoutMs: number = COMPARISON_LIMITS.timeoutMs,
): Promise<{ state: 'ok' | 'none'; chartId?: string; stars: ComparisonStar[] }> {
  const response = await fetcher(vspUrl(target, query), {
    method: 'GET',
    headers: { accept: 'application/json' },
    redirect: 'error',
    signal: AbortSignal.timeout(Math.max(1, timeoutMs)),
  });
  if (!response.ok) throw new Error(`VSP answered ${response.status}`);
  const parsed = parseVsp(JSON.parse(await readBounded(response, COMPARISON_LIMITS.bodyBytes)));
  return { state: parsed.stars.length ? 'ok' : 'none', ...parsed };
}

// ------------------------------------------------------------ storage

const pkOf = (id: string) => `REQ#${id}`;

async function storedItems(deps: ComparisonDeps, id: string): Promise<ComparisonItem[]> {
  const items: ComparisonItem[] = [];
  let start: Raw | undefined;
  do {
    const page = (await deps.db.send(
      new QueryCommand({
        TableName: deps.table,
        KeyConditionExpression: 'pk = :pk AND begins_with(sk, :c)',
        ExpressionAttributeValues: { ':pk': pkOf(id), ':c': COMP_PREFIX },
        ConsistentRead: true,
        ExclusiveStartKey: start,
      }),
    )) as { Items?: Raw[]; LastEvaluatedKey?: Raw };
    items.push(...((page.Items ?? []) as unknown as ComparisonItem[]));
    start = page.LastEvaluatedKey;
  } while (start);
  return items;
}

const samePlace = (a: ComparisonItem, target: Target, query: ComparisonItem['query']) =>
  a.target.raDeg === target.raDeg &&
  a.target.decDeg === target.decDeg &&
  a.query.fovArcmin === query.fovArcmin &&
  a.query.maglimit === query.maglimit;

/** Why an item needs fetching: missing or moved (`stale`), old (`old`), or a failure to retry (`retry`). */
function needs(item: ComparisonItem | undefined, target: Target, at: number, sweep: boolean): 'stale' | 'old' | 'retry' | undefined {
  const query = queryFor(target);
  if (!item || item.source !== 'aavso-vsp' || !samePlace(item, target, query)) return 'stale';
  if (item.state === 'failed') return sweep && item.attempts < COMPARISON_LIMITS.attemptsMax ? 'retry' : undefined;
  if (sweep && at - Date.parse(item.fetchedAt) > COMPARISON_LIMITS.refreshDays * DAY_MS) return 'old';
  return undefined;
}

export interface RefreshResult {
  fetched: number;
  failed: number;
  removed: number;
  /** Targets left without current data because the time budget ran out (the sweep fills them in). */
  deferred: number;
}

/**
 * Brings a request's COMP# items in line with its targets: removes items for targets that no longer exist (or all
 * of them when the science case needs none), removes items whose target moved, and fetches missing ones until
 * `deadline` (a clock value). `sweep` also retries failures and refreshes old sequences. Never throws for a
 * source failure: that is stored as `failed`; DynamoDB errors are thrown.
 */
export async function refreshComparisons(
  deps: ComparisonDeps,
  request: { id: string; data: Pick<RequestInput, 'scienceCase' | 'targets'> },
  deadline: number,
  sweep = false,
): Promise<RefreshResult> {
  const result: RefreshResult = { fetched: 0, failed: 0, removed: 0, deferred: 0 };
  const targets = needsComparisonStars(request.data.scienceCase) ? request.data.targets : [];
  const byIndex = new Map<string, ComparisonItem>();
  for (const item of await storedItems(deps, request.id)) byIndex.set(item.sk, item);

  const remove = async (sk: string) => {
    await deps.db.send(new DeleteCommand({ TableName: deps.table, Key: { pk: pkOf(request.id), sk } }));
    byIndex.delete(sk);
    result.removed++;
  };
  const wanted = new Set(targets.map((_, i) => compSk(i)));
  for (const sk of [...byIndex.keys()]) if (!wanted.has(sk)) await remove(sk);

  for (const [i, target] of targets.entries()) {
    const sk = compSk(i);
    const existing = byIndex.get(sk);
    const why = needs(existing, target, deps.clock(), sweep);
    if (!why) continue;
    const left = deadline - deps.clock();
    if (left < 500) {
      // Out of time: a moved target's old stars must not be used meanwhile.
      if (why === 'stale' && existing) await remove(sk);
      result.deferred++;
      continue;
    }
    const query = queryFor(target);
    const base = { pk: pkOf(request.id), sk, source: 'aavso-vsp' as const, target: { raDeg: target.raDeg, decDeg: target.decDeg }, query };
    let item: ComparisonItem;
    try {
      const got = await fetchVsp(deps.fetcher, target, query, Math.min(COMPARISON_LIMITS.timeoutMs, left));
      item = { ...base, ...got, fetchedAt: new Date(deps.clock()).toISOString(), attempts: 0 };
      result.fetched++;
    } catch (err) {
      // Only the failure's kind: never the request, the owner or the response body.
      console.error(JSON.stringify({ event: 'comparison-fetch-failed', source: 'aavso-vsp', error: err instanceof Error ? err.name : 'unknown' }));
      const previous = why === 'stale' ? undefined : existing;
      // An old but good sequence stays usable when its refresh fails.
      if (previous && previous.state !== 'failed') {
        result.failed++;
        continue;
      }
      item = { ...base, state: 'failed', stars: [], fetchedAt: new Date(deps.clock()).toISOString(), attempts: (previous?.attempts ?? 0) + 1 };
      result.failed++;
    }
    await deps.db.send(new PutCommand({ TableName: deps.table, Item: JSON.parse(JSON.stringify(item)) as Raw }));
    byIndex.set(sk, item);
  }
  return result;
}

/** The analysis task's read: the usable stars per target index (state ok, target unchanged). */
export function usableComparisons(items: readonly ComparisonItem[], targets: readonly Target[]): Map<number, ComparisonItem> {
  const out = new Map<number, ComparisonItem>();
  for (const [i, target] of targets.entries()) {
    const item = items.find((c) => c.sk === compSk(i));
    if (item && item.state === 'ok' && samePlace(item, target, queryFor(target))) out.set(i, item);
  }
  return out;
}
