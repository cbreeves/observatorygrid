// SPDX-License-Identifier: Apache-2.0
// Matching a request against an observer's train–site pairs (docs/design/science-requests.md §5, §6), and ranking
// requests for search.
//  - A pair is `match` when every hard requirement passes, `match-if` when none fails but some are unknown,
//    and `no` when any hard requirement fails. Visibility is always evaluated, as hard.
//  - The best pair: by outcome, then most preferred requirements passed, then fewest unknown hard requirements.
import { computeCapabilities, type CapabilitySummary } from '../equipment/capabilities.ts';
import type { Item, Profile, Site, Train } from '../equipment/types.ts';
import { evaluateRequirement, type EvalContext, type Evaluation } from './registry.ts';
import type { Priority, Requirement, RequirementResult, ScienceRequest } from './types.ts';

export type MatchOutcome = 'match' | 'match-if' | 'no';

export interface PairInput {
  train: Train;
  /** The observer's items (at least those the train uses). */
  items: readonly Item[];
  site: Site;
  /** The train's summary for this site; computed when absent. */
  summary?: CapabilitySummary;
}

export interface PairEvaluation {
  trainId: string;
  siteId: string;
  outcome: MatchOutcome;
  results: RequirementResult[];
  preferredPassed: number;
  hardUnknown: number;
}

export interface RequestEvaluation {
  outcome: MatchOutcome;
  pairs: PairEvaluation[];
  /** Undefined when there are no pairs. */
  best?: PairEvaluation;
}

const OUTCOME_RANK: Record<MatchOutcome, number> = { match: 0, 'match-if': 1, no: 2 };
const PRIORITY_RANK: Record<Priority, number> = { urgent: 0, high: 1, normal: 2 };

/** The requirements evaluated: visibility (hard) first, then the request's others in order. */
export function effectiveRequirements(request: Pick<ScienceRequest, 'requirements'>): Requirement[] {
  return [{ key: 'visibility', value: true, strength: 'hard' }, ...request.requirements.filter((q) => q.key !== 'visibility')];
}

export function comparePairs(a: PairEvaluation, b: PairEvaluation): number {
  return OUTCOME_RANK[a.outcome] - OUTCOME_RANK[b.outcome] || b.preferredPassed - a.preferredPassed || a.hardUnknown - b.hardUnknown;
}

/** Evaluates a request for every pair. `now` (ms) defaults to the current time. */
export function evaluateRequest(
  request: ScienceRequest, pairs: readonly PairInput[], profile: Profile, opts: { now?: number } = {},
): RequestEvaluation {
  const now = opts.now ?? Date.now();
  const requirements = effectiveRequirements(request);
  // Visibility depends only on the site: evaluate it once per site.
  const visibilityBySite = new Map<string, Evaluation>();
  const out: PairEvaluation[] = pairs.map((pair) => {
    const ctx: EvalContext = {
      request, train: pair.train, items: pair.items, site: pair.site, profile, now,
      summary: pair.summary ?? computeCapabilities(pair.train, pair.items, pair.site),
    };
    const results: RequirementResult[] = requirements.map((q) => {
      let e: Evaluation;
      if (q.key === 'visibility') {
        e = visibilityBySite.get(pair.site.id) ?? evaluateRequirement('visibility', true, ctx);
        visibilityBySite.set(pair.site.id, e);
      } else {
        e = evaluateRequirement(q.key, q.value as never, ctx);
      }
      return { key: q.key, strength: q.strength, ...e };
    });
    const hard = results.filter((r) => r.strength === 'hard');
    const outcome: MatchOutcome = hard.some((r) => r.outcome === 'fail') ? 'no' : hard.some((r) => r.outcome === 'unknown') ? 'match-if' : 'match';
    return {
      trainId: pair.train.id,
      siteId: pair.site.id,
      outcome,
      results,
      preferredPassed: results.filter((r) => r.strength === 'preferred' && r.outcome === 'pass').length,
      hardUnknown: hard.filter((r) => r.outcome === 'unknown').length,
    };
  });
  const best = [...out].sort(comparePairs)[0];
  return { outcome: best?.outcome ?? 'no', pairs: out, best };
}

/** The soonest start of the request's time at or after `now` (ms): Infinity when it has passed. */
export function soonestStart(request: Pick<ScienceRequest, 'time' | 'publishedAt'>, now: number): number {
  const t = request.time;
  if (t.mode === 'windows') {
    const live = t.windows.filter((w) => Date.parse(w.endUtc) > now).map((w) => Math.max(now, Date.parse(w.startUtc)));
    return live.length ? Math.min(...live) : Infinity;
  }
  if (t.mode === 'campaign') {
    const end = Date.parse(`${t.endDate}T00:00:00Z`) + 86_400_000;
    return end > now ? Math.max(now, Date.parse(`${t.startDate}T00:00:00Z`)) : Infinity;
  }
  return Date.parse(t.untilUtc) > now ? Math.max(now, request.publishedAt ? Date.parse(request.publishedAt) : now) : Infinity;
}

/**
 * Ranks search results (§6): outcome (match, match-if, no), then priority (urgent, high, normal), then preferred
 * requirements passed by the best pair, then the soonest window. Returns a new array; ties keep their order.
 */
export function rankRequests<T extends { request: ScienceRequest; evaluation: RequestEvaluation }>(entries: readonly T[], now: number = Date.now()): T[] {
  const key = (e: T) => ({
    outcome: OUTCOME_RANK[e.evaluation.outcome],
    priority: PRIORITY_RANK[e.request.priority],
    preferred: e.evaluation.best?.preferredPassed ?? 0,
    soonest: soonestStart(e.request, now),
  });
  return entries
    .map((e, i) => ({ e, i, k: key(e) }))
    .sort((a, b) =>
      a.k.outcome - b.k.outcome || a.k.priority - b.k.priority || b.k.preferred - a.k.preferred ||
      (a.k.soonest === b.k.soonest ? 0 : a.k.soonest < b.k.soonest ? -1 : 1) || a.i - b.i)
    .map((x) => x.e);
}
