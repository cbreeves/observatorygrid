// SPDX-License-Identifier: Apache-2.0
import type { CapabilitySummary, Item, Profile, Site, Train } from '../../../shared/equipment';

export type TrainWithSummary = Train & { summary: CapabilitySummary };
/** A site as the API sends it: `location` is null if it couldn't be decrypted. */
export type SiteView = Omit<Site, 'location'> & { location: Site['location'] | null; locationUnavailable?: true };

export interface EquipmentData {
  items: Item[];
  trains: TrainWithSummary[];
  sites: SiteView[];
  profile: Profile;
  limits: { items: number; trains: number; sites: number };
}

export type Call = <T>(path: string, init?: { method?: string; body?: unknown }) => Promise<T>;

/** Where an "unknown" value is entered. */
export type Target = { tab: 'inventory'; itemId: string } | { tab: 'sites'; siteId: string };

export interface Nav {
  edit(target: Target): void;
}
