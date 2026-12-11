// SPDX-License-Identifier: Apache-2.0
// Comparison-star sources for photometry (docs/design/photometry.md §2 decision 3, spike T-102): which sources
// ObservatoryGrid may use, their terms as recorded in analysis/THIRD-PARTY.md and LICENSING.md, and the credit
// lines the UI shows beneath a light curve (§4). Shared by the API (which fetches and stores comparison stars with
// a request) and the site (which shows the credits).
import type { ScienceCase } from '../requests/types.ts';
import { photometryCaseOf } from './results.ts';

export type ComparisonSourceId = 'aavso-vsp';

export interface ComparisonSource {
  id: ComparisonSourceId;
  /** The source's name as shown to users. */
  name: string;
  /** The credit lines shown beneath a light curve whose magnitudes use this source, in order. */
  credits: readonly string[];
  /** Where users can read about the source and its terms. */
  url: string;
  /** Whether its terms are recorded and allow our use (CLAUDE.md rule 1). Nothing fetches from a source that is not. */
  usable: boolean;
}

/**
 * Candidate sources. AAVSO VSP is accepted provisionally by the human's decision of 2026-12-10 (T-102): AAVSO
 * publishes no terms of use for VSP, and its Data Usage Guidelines (2025-10-01) ask only for acknowledgement. The
 * human has asked aavso@aavso.org in writing; T-119 records the answer, and if AAVSO objects or sets conditions this
 * goes back to `usable: false` (or is adapted). AAVSO's answer must be recorded before ObservatoryGrid charges for
 * anything. The credits are the APASS acknowledgement from those guidelines, plus a VSP line.
 * Gaia DR3 is not one of them: its CC BY-NC 3.0 IGO licence is admitted only for the ASTAP star
 * database and the test extract (CLAUDE.md rule 1); see analysis/THIRD-PARTY.md "Comparison-star sources".
 */
export const COMPARISON_SOURCES: Record<ComparisonSourceId, ComparisonSource> = {
  'aavso-vsp': {
    id: 'aavso-vsp',
    name: 'AAVSO Variable Star Plotter',
    credits: [
      'Comparison-star sequences from the AAVSO Variable Star Plotter (VSP), American Association of Variable Star Observers, aavso.org',
      'This research was made possible through the use of the AAVSO Photometric All-Sky Survey (APASS), funded by the Robert Martin Ayers Sciences Fund and NSF AST-1412587',
    ],
    url: 'https://www.aavso.org/apps/vsp/',
    usable: true,
  },
};

/**
 * Whether a published request gets comparison stars (decision 1): every request whose responses are measured as a
 * light curve, i.e. transit and variable-star requests, and Custom requests with the `photometry` flag (T-104, T-129).
 */
export const needsComparisonStars = (request: { scienceCase: ScienceCase; photometry?: boolean | undefined }): boolean =>
  photometryCaseOf(request) !== undefined;

export const usableComparisonSources = (): ComparisonSourceId[] =>
  (Object.keys(COMPARISON_SOURCES) as ComparisonSourceId[]).filter((id) => COMPARISON_SOURCES[id].usable);

/** The credit lines for the sources a set of stored comparison items used, in a stable order, without repeats. */
export function comparisonCredits(sources: Iterable<ComparisonSourceId>): string[] {
  const used = new Set(sources);
  const lines = (Object.keys(COMPARISON_SOURCES) as ComparisonSourceId[]).filter((id) => used.has(id)).flatMap((id) => COMPARISON_SOURCES[id].credits);
  return [...new Set(lines)];
}
