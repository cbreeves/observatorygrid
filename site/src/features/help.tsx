// SPDX-License-Identifier: Apache-2.0
// Whether help is on: the `help` flag, through the same registry entry as the nav item (nav.ts),
// so the link, the route and the articles can't disagree.
import type { ReactNode } from 'react';
import { Gate, type AccessState } from './access';
import { isItemVisible } from './nav';

export function isHelpOn(state: AccessState & { ready: boolean }): boolean {
  return isItemVisible('help', state);
}

/** Renders its children when help is on, otherwise `fallback`: the `help` flag's gate for routes. */
export function HelpGate({ fallback = null, children }: { fallback?: ReactNode; children: ReactNode }) {
  return <Gate item="help" fallback={fallback}>{children}</Gate>;
}
