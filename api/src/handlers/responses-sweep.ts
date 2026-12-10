// SPDX-License-Identifier: Apache-2.0
// The daily retention sweep (docs/design/request-responses.md §8), invoked by an EventBridge
// schedule: warning emails 30 days before retention ends, deleting expired files, releasing stale
// upload reservations. Placeholder until T-074: it does nothing yet.

export interface SweepResult {
  warned: number;
  expired: number;
  released: number;
}

export async function handler(): Promise<SweepResult> {
  const result = { warned: 0, expired: 0, released: 0 };
  console.log(JSON.stringify({ event: 'responses-sweep', ...result }));
  return result;
}
