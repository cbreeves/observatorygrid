// SPDX-License-Identifier: Apache-2.0
// Spacing between siblings (docs/design/ui.md §5): screens use these, not one-off margins.
import { HelpLink } from '../help/HelpLink';
import type { ElementType, HTMLAttributes, ReactNode } from 'react';

export type Gap = 1 | 2 | 3 | 4 | 5 | 6;

interface SpacingProps extends HTMLAttributes<HTMLElement> {
  /** A --space-N token. */
  gap?: Gap;
  /** The element to render (div by default), for example `nav` or `ul`. */
  as?: ElementType;
  children?: ReactNode;
}

const classes = (...c: (string | undefined)[]) => c.filter(Boolean).join(' ');

/** Children one under another, `gap` apart. */
export function Stack({ gap = 3, as: Tag = 'div', className, children, ...rest }: SpacingProps) {
  return <Tag className={classes('stack', `gap-${gap}`, className)} {...rest}>{children}</Tag>;
}

/** Children side by side, `gap` apart, wrapping when the row is full. */
export function Cluster({ gap = 2, as: Tag = 'div', className, children, ...rest }: SpacingProps) {
  return <Tag className={classes('cluster', `gap-${gap}`, className)} {...rest}>{children}</Tag>;
}

/** One row of search, filters and actions above a table or list. `end` is pushed to the right. */
export function Toolbar({ children, end }: { children?: ReactNode; end?: ReactNode }) {
  return (
    <div className="toolbar">
      {children}
      {end && <div className="toolbar-end cluster gap-2">{end}</div>}
    </div>
  );
}

/** A page's title, an optional one-line description, and page-level actions. */
export function PageHeader({ title, description, actions }: { title: ReactNode; description?: ReactNode; actions?: ReactNode }) {
  return (
    <header className="page-header">
      <div className="page-header-text">
        <h1 tabIndex={-1}>{title}</h1>
        {description && <p>{description}</p>}
      </div>
      <div className="cluster gap-2">
        {actions}
        <HelpLink />
      </div>
    </header>
  );
}

/** The page's main region: the target of the skip link and of route-change focus (it has the id `main`). */
export function Main({ className, children }: { className?: string; children?: ReactNode }) {
  return (
    <main id="main" tabIndex={-1} className={className}>
      {children}
    </main>
  );
}
