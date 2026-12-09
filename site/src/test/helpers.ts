// SPDX-License-Identifier: Apache-2.0
// Test helpers for every screen (docs/design/help.md §5): keyboard order and accessibility rules.
import axe from 'axe-core';
import userEvent from '@testing-library/user-event';
import { expect } from 'vitest';

/** The accessible name of an element, as far as tab-order tests need it. */
export function nameOf(el: Element): string {
  const text = (e: Element | null | undefined) => (e?.textContent ?? '').replace(/\s+/g, ' ').trim();
  const labelledby = el.getAttribute('aria-labelledby');
  if (labelledby) {
    return labelledby.split(/\s+/).map((id) => text(el.ownerDocument.getElementById(id))).join(' ').trim();
  }
  const label = el.getAttribute('aria-label');
  if (label) return label.trim();
  if (el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement) {
    const viaLabel = [...(el.labels ?? [])].map((l) => text(l)).join(' ').trim();
    if (viaLabel) return viaLabel;
    if (el instanceof HTMLInputElement && ['button', 'submit', 'reset'].includes(el.type)) return el.value;
    return el.getAttribute('placeholder') ?? '';
  }
  return text(el) || el.getAttribute('alt') || '';
}

/**
 * Presses Tab from the start of `container` and asserts that focus visits exactly `names`, in order
 * (matching accessible names; a RegExp matches a pattern). Focus must stay inside the container.
 */
export async function expectTabOrder(container: HTMLElement, names: (string | RegExp)[]): Promise<void> {
  const user = userEvent.setup();
  (document.activeElement as HTMLElement | null)?.blur?.();
  const seen: string[] = [];
  for (let i = 0; i < names.length; i++) {
    await user.tab();
    const active = document.activeElement;
    expect(active && container.contains(active), `Tab ${i + 1} left the container (focus on ${active?.tagName})`).toBe(true);
    seen.push(nameOf(active as Element));
  }
  // A RegExp entry that matches is replaced by the actual name, so toEqual shows only real differences.
  const expected = names.map((n, i) => (typeof n === 'string' || !n.test(seen[i]) ? String(n) : seen[i]));
  expect(seen, 'tab order').toEqual(expected);
}

/** Runs axe-core's WCAG A/AA rules on `container`; fails listing each violation (except rule ids in `known`). Colour contrast needs a real browser, so it is skipped. */
export async function expectNoAxeViolations(container: HTMLElement, known: string[] = []): Promise<void> {
  const results = await axe.run(container, {
    runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'] },
    rules: { 'color-contrast': { enabled: false }, region: { enabled: false } },
  });
  // `known`: rule ids that are accepted for this one container, each with a reason at the call site.
  const violations = results.violations.filter((v) => !known.includes(v.id));
  const report = violations
    .map((v) => `${v.id}: ${v.help}\n${v.nodes.map((n) => `  ${n.html}`).join('\n')}`)
    .join('\n');
  expect(violations, report).toEqual([]);
}
