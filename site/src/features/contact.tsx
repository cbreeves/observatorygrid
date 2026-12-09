// SPDX-License-Identifier: Apache-2.0
// Whether the contact form is on: the `contact` flag, through the same registry entry as the footer link
// (nav.ts), so the link, the route and the page can't disagree.
import type { ReactNode } from 'react';
import { Gate } from './access';

/** Renders its children when the contact form is on, otherwise `fallback`: the flag's gate for the /contact route. */
export function ContactGate({ fallback = null, children }: { fallback?: ReactNode; children: ReactNode }) {
  return <Gate item="contact" fallback={fallback}>{children}</Gate>;
}
