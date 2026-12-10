// SPDX-License-Identifier: Apache-2.0
// The response of GET /api/costs (api/src/lib/costs.ts, CostsView).
export interface ServiceLine { service: string; amount: number; share: number; count?: number }
export interface Adjustment { name: string; amount: number }
export interface MonthView {
  month: string;
  estimated: boolean;
  services: ServiceLine[];
  usage: number;
  adjustments: Adjustment[];
  net: number;
  users: number | null;
  visits: number | null;
  perUser: number | null;
  perThousandVisits: number | null;
}
export interface CostsView {
  fetchedAt: string;
  estimated: boolean;
  currency: string;
  lastMonth: MonthView | null;
  thisMonth: MonthView | null;
  daily: { day: string; services: { service: string; amount: number }[] }[];
  months: MonthView[];
}
