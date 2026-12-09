// SPDX-License-Identifier: Apache-2.0
import { COUNTRY_CODES } from '../../../shared/researcher-application';

const names = new Intl.DisplayNames(['en'], { type: 'region' });

export function countryName(code: string): string {
  try {
    return names.of(code) ?? code;
  } catch {
    return code;
  }
}

/** [code, name] for every accepted country, sorted by name. */
export const COUNTRY_OPTIONS: [string, string][] = [...COUNTRY_CODES]
  .map((c): [string, string] => [c, countryName(c)])
  .sort((a, b) => a[1].localeCompare(b[1], 'en'));
