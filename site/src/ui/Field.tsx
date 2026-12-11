// SPDX-License-Identifier: Apache-2.0
// Form rows (docs/design/ui.md §5): the label in the --label-w column, the control beside it.
import type { GlossaryKey } from '../help/glossary';
import { Tip } from './Tip';
import { cloneElement, isValidElement, type ReactElement, type ReactNode } from 'react';

/** The props Field sets on its control. */
interface ControlProps {
  id?: string;
  'aria-describedby'?: string;
  'aria-invalid'?: boolean | 'true' | 'false';
}

const join = (...ids: (string | undefined)[]) => ids.filter(Boolean).join(' ') || undefined;

export interface FieldProps {
  label: ReactNode;
  /** The control's id; the hint and error get `${id}-hint` and `${id}-error`. */
  id: string;
  hint?: ReactNode;
  error?: ReactNode;
  /** Shown inline after the label text, inside the label (for example the 👁 observer marker). */
  marker?: ReactNode;
  /** A character count or similar, under the control between the hint and the error. */
  count?: ReactNode;
  /** A glossary term: an ⓘ tip after the label (definitions and background only). */
  tip?: GlossaryKey;
  /** One control element; Field gives it the id, aria-describedby and aria-invalid. */
  children: ReactElement<ControlProps>;
}

/** One form row: label (with its marker), control, then hint, count and error under the control. */
export function Field({ label, id, hint, error, marker, count, tip, children }: FieldProps) {
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const control = isValidElement(children)
    ? cloneElement(children, {
        id,
        'aria-describedby': join(children.props['aria-describedby'], hintId, errorId),
        'aria-invalid': error ? true : children.props['aria-invalid'],
      })
    : children;
  const labelEl = (
    <label className="field-label" htmlFor={id}>
      {label}
      {marker && <span className="field-marker">{marker}</span>}
    </label>
  );
  return (
    <div className="field">
      {tip ? (
        <div className="field-label-row">
          {labelEl}
          <Tip term={tip} />
        </div>
      ) : (
        labelEl
      )}
      <div className="field-control">
        {control}
        {hint && <span id={hintId} className="field-hint">{hint}</span>}
        {count}
        {error && <span id={errorId} className="field-error" role="alert">{error}</span>}
      </div>
    </div>
  );
}

export interface CheckFieldProps {
  label: ReactNode;
  hint?: ReactNode;
  /** The id of the hint, when the checkbox refers to it with aria-describedby. */
  hintId?: string;
  /** A glossary term: an ⓘ tip after the label (outside it, so the button is not part of the label). */
  tip?: GlossaryKey;
  /** The checkbox (or radio) input. */
  children: ReactNode;
}

/** A checkbox with its label on the right, in the control column, so it lines up with the controls above. */
export function CheckField({ label, hint, hintId, tip, children }: CheckFieldProps) {
  return (
    <div className="field field-check">
      <div className="field-control">
        {tip ? (
          <span className="check-label-row">
            <label className="checkbox">
              {children}
              <span>{label}</span>
            </label>
            <Tip term={tip} />
          </span>
        ) : (
          <label className="checkbox">
            {children}
            <span>{label}</span>
          </label>
        )}
        {hint && <span id={hintId} className="field-hint">{hint}</span>}
      </div>
    </div>
  );
}

export interface FieldGroupProps {
  legend: ReactNode;
  /** Used for the hint and error ids (`${id}-hint`, `${id}-error`). */
  id: string;
  hint?: ReactNode;
  error?: ReactNode;
  marker?: ReactNode;
  /** A glossary term: an ⓘ tip after the legend. */
  tip?: GlossaryKey;
  /** The checkboxes or radios. */
  children: ReactNode;
}

/** A fieldset of checkboxes or radios: the legend in the label column, the options in the control column. */
export function FieldGroup({ legend, id, hint, error, marker, tip, children }: FieldGroupProps) {
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  return (
    <fieldset className="field-group" aria-describedby={join(hintId, errorId)}>
      <legend className="field-label">
        {legend}
        {marker && <span className="field-marker">{marker}</span>}
        {tip && <Tip term={tip} />}
      </legend>
      <div className="field-control">
        {children}
        {hint && <span id={hintId} className="field-hint">{hint}</span>}
        {error && <span id={errorId} className="field-error" role="alert">{error}</span>}
      </div>
    </fieldset>
  );
}
