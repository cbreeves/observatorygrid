// SPDX-License-Identifier: Apache-2.0
// After a flag change, API instances disagree for up to ~10 s (docs/design/feature-flags.md §4), so a route
// behind a flag that /api/me reported as on may answer 404 `not_found` for a few seconds. The API call helper
// uses this to wait and retry before it lets the site re-read /api/me and drop the nav item.
import type { FlagName } from './flags';

/** API paths (without /api) behind each flag: the routes that answer 404 when it is off. */
const FLAGGED_ROUTES: { flag: FlagName; pattern: RegExp }[] = [
  { flag: 'researchers', pattern: /^\/researcher(-applications)?(\/|\?|$)/ },
];

/** The flag a path sits behind, if any. */
export function flagForPath(path: string): FlagName | undefined {
  return FLAGGED_ROUTES.find((r) => r.pattern.test(path))?.flag;
}

/** Waits before each retry; the total is about 15 s. */
export const RETRY_DELAYS_MS = [3_000, 4_000, 4_000, 4_000];
