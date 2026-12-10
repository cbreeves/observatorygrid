// SPDX-License-Identifier: Apache-2.0
// Comparison-star sources for photometry (docs/design/photometry.md §2 decision 3, spike T-102): which sources
// ObservatoryGrid may use, their terms as recorded in analysis/THIRD-PARTY.md and LICENSING.md, and the credit
// lines the UI shows beneath a light curve (§4). Shared by the API (which fetches and stores comparison stars with
// a request) and the site (which shows the credits).
import type { ScienceCase } from '../requests/types.ts';

export type ComparisonSourceId = 'aavso-vsp';

export interface ComparisonSource {
  id: ComparisonSourceId;
  /** The source's name as shown to users. */
  name: string;
  /** The credit line shown beneath a light curve whose magnitudes use this source. */
  credit: string;
  /** Where users can read about the source and its terms. */
  url: string;
  /** Whether its terms are recorded and allow our use (CLAUDE.md rule 1). Nothing fetches from a source that is not. */
  usable: boolean;
}

/**
 * Candidate sources. AAVSO VSP is not usable yet: its terms could not be confirmed (T-102 is blocked on the human).
 * Gaia DR3 is not one of them: its CC BY-NC 3.0 IGO licence is admitted only for the ASTAP star
 * database and the test extract (CLAUDE.md rule 1); see analysis/THIRD-PARTY.md "Comparison-star sources".
 */
export const COMPARISON_SOURCES: Record<ComparisonSourceId, ComparisonSource> = {
  'aavso-vsp': {
    id: 'aavso-vsp',
    name: 'AAVSO Variable Star Plotter',
    credit: 'Comparison-star photometry from the AAVSO Variable Star Plotter (VSP), AAVSO, aavso.org',
    url: 'https://www.aavso.org/apps/vsp/',
    usable: false,
  },
};

/** Science cases whose published requests get comparison stars (decision 1; a Custom `photometry` flag is T-104's). */
export const PHOTOMETRY_SCIENCE_CASES: readonly ScienceCase[] = ['exoplanet-transit', 'variable-stars'];

export const needsComparisonStars = (scienceCase: ScienceCase): boolean => PHOTOMETRY_SCIENCE_CASES.includes(scienceCase);

export const usableComparisonSources = (): ComparisonSourceId[] =>
  (Object.keys(COMPARISON_SOURCES) as ComparisonSourceId[]).filter((id) => COMPARISON_SOURCES[id].usable);

/** The credit lines for the sources a set of stored comparison items used, in a stable order, without repeats. */
export function comparisonCredits(sources: Iterable<ComparisonSourceId>): string[] {
  const used = new Set(sources);
  return (Object.keys(COMPARISON_SOURCES) as ComparisonSourceId[]).filter((id) => used.has(id)).map((id) => COMPARISON_SOURCES[id].credit);
}
