// SPDX-License-Identifier: Apache-2.0
import { useId, type ReactNode } from 'react';

export interface GroupProps {
  title?: ReactNode;
  /** The group's buttons, primary first. They render in the group's own footer, inside its border. */
  actions?: ReactNode;
  tone?: 'default' | 'danger';
  children?: ReactNode;
}

/** A bordered section of a screen. Every form or edit set has one, and its buttons belong to it. */
export function Group({ title, actions, tone = 'default', children }: GroupProps) {
  const titleId = useId();
  return (
    <section className={tone === 'danger' ? 'group group-danger' : 'group'} aria-labelledby={title ? titleId : undefined}>
      {title && <h2 id={titleId} className="group-title">{title}</h2>}
      <div className="group-body">{children}</div>
      {actions && <div className="group-footer">{actions}</div>}
    </section>
  );
}
