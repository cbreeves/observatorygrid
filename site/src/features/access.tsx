// SPDX-License-Identifier: Apache-2.0
// The one rule for anything that can appear or not (docs/design/feature-flags.md §5):
// shown only when its feature is enabled for this user AND the user holds every listed permission.
import type { ReactNode } from 'react';
import { useAuth } from '../auth/AuthContext';
import type { FlagName } from './flags';
import { isItemVisible } from './nav';

export interface Access {
  feature?: FlagName;
  /** One permission or several; all must hold. `authenticated` means signed in. */
  permission?: string | string[];
  /** Alternatives: when set, holding at least one of these also satisfies the permission rule (an OR; combines with `permission` by AND). */
  anyPermission?: string[];
}

/** What the rule needs to know about the visitor. */
export interface AccessState {
  signedIn: boolean;
  permissions: readonly string[];
  features: readonly string[];
}

/** Pure form of the rule. No access means visible to everyone. */
export function canSee(access: Access | undefined, state: AccessState): boolean {
  if (!access) return true;
  if (access.feature && !state.features.includes(access.feature)) return false;
  const needs = access.permission === undefined ? [] : Array.isArray(access.permission) ? access.permission : [access.permission];
  const holds = (p: string) => (p === 'authenticated' ? state.signedIn : state.signedIn && state.permissions.includes(p));
  if (access.anyPermission && !access.anyPermission.some(holds)) return false;
  return needs.every(holds);
}

/** The visitor's state, and whether it is known yet. Until it is, nothing gated is visible. */
export function useAccessState(): AccessState & { ready: boolean } {
  const { status, permissions, features, ready } = useAuth();
  return { signedIn: status === 'signedIn', permissions, features, ready };
}

export function useAccess(access: Access | undefined): boolean {
  const state = useAccessState();
  return !access || (state.ready && canSee(access, state));
}

/**
 * Renders its children when the access holds, otherwise `fallback` (nothing by default).
 * `item` names a registry entry (features/nav.ts), whose access, and whose `visibleIfAnyIn` parent rule, apply:
 * the link and the URL can't disagree.
 */
export function Gate({ access, item, fallback = null, children }: { access?: Access; item?: string; fallback?: ReactNode; children: ReactNode }) {
  const state = useAccessState();
  const open = item ? isItemVisible(item, state) : !access || (state.ready && canSee(access, state));
  return open ? <>{children}</> : <>{fallback}</>;
}
