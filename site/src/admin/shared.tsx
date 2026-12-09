// SPDX-License-Identifier: Apache-2.0
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { ApiError } from '../auth/api';
import { useAuth } from '../auth/AuthContext';
import { CheckField, FieldGroup, Stack } from '../ui';

/** The message to show for anything thrown by an API call. */
export function errorText(err: unknown): string {
  return err instanceof ApiError ? err.message : 'Something went wrong. Please try again.';
}

export function ErrorNote({ error }: { error: string | null }) {
  if (!error) return null;
  return (
    <p className="error" role="alert">
      {error}
    </p>
  );
}

/** Inline code for a permission, role or route name. */
export const Code = ({ children }: { children: ReactNode }) => <code>{children}</code>;

/** Loads data on mount and on reload(); errors are kept in `error`, the last data stays. */
export function useLoad<T>(load: () => Promise<T>): { data: T | null; error: string | null; loading: boolean; reload(): void } {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);
  const loadRef = useRef(load);
  loadRef.current = load;
  useEffect(() => {
    let live = true;
    setLoading(true);
    loadRef.current().then(
      (value) => {
        if (!live) return;
        setData(value);
        setError(null);
        setLoading(false);
      },
      (err) => {
        if (!live) return;
        setError(errorText(err));
        setLoading(false);
      },
    );
    return () => {
      live = false;
    };
  }, [tick]);
  return { data, error, loading, reload: useCallback(() => setTick((t) => t + 1), []) };
}

export interface Pending {
  title: string;
  /** What the change does, one line each; shown as a list. */
  effects: ReactNode[];
  confirmLabel: string;
  /** Throws to keep the dialog open with the error shown in it. */
  run(): Promise<void>;
}

/**
 * A modal that names the effect of a change before it is made. API errors are shown inside it
 * and it stays open, so nothing the admin typed is lost.
 */
export function ConfirmDialog({ pending, onClose, extraError }: { pending: Pending; onClose(): void; extraError?: (err: unknown) => ReactNode }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const titleId = useId();
  const box = useRef<HTMLDivElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    cancel.current?.focus();
    return () => previous?.focus?.();
  }, []);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape' && !busy) {
      e.stopPropagation();
      onClose();
    } else if (e.key === 'Tab' && box.current) {
      const items = [...box.current.querySelectorAll<HTMLElement>('button:not(:disabled)')];
      const first = items[0];
      const last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last?.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first?.focus();
      }
    }
  };

  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      await pending.run();
      onClose();
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  };

  return (
    <div className="dialog-backdrop">
      <div ref={box} className="dialog" role="dialog" aria-modal="true" aria-labelledby={titleId} onKeyDown={onKeyDown}>
        <h2 id={titleId} className="dialog-title">
          {pending.title}
        </h2>
        <Stack gap={3} className="dialog-body">
          <ul className="admin-effects">
            {pending.effects.map((effect, i) => (
              <li key={i}>{effect}</li>
            ))}
          </ul>
          {error !== null && <ErrorNote error={errorText(error)} />}
          {error !== null && extraError?.(error)}
        </Stack>
        <div className="dialog-footer">
          <button ref={cancel} type="button" className="button button-secondary" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="button" className="button" onClick={() => void confirm()} disabled={busy}>
            {busy ? 'Working…' : pending.confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

/** `ask(p)` opens the dialog; render `dialog` once in the tab. */
export function useConfirm(extraError?: (err: unknown) => ReactNode) {
  const [pending, setPending] = useState<Pending | null>(null);
  const dialog = pending ? <ConfirmDialog pending={pending} onClose={() => setPending(null)} extraError={extraError} /> : null;
  return { ask: setPending, dialog };
}

/** A button that is disabled with its reason shown next to it (and read by screen readers). */
export function GuardedButton({
  reason,
  children,
  className = 'button button-quiet button-sm',
  ...rest
}: { reason?: string | null; children: ReactNode; className?: string } & Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'className'>) {
  const id = useId();
  return (
    <span className="guarded">
      <button type="button" {...rest} className={className} disabled={!!reason || rest.disabled} aria-describedby={reason ? id : undefined}>
        {children}
      </button>
      {reason && (
        <span id={id} className="hint">
          {reason}
        </span>
      )}
    </span>
  );
}

/** Checkboxes for a set of names; `locked` ones are fixed, each with the reason. */
export function CheckList({
  legend,
  options,
  selected,
  onChange,
  locked = {},
}: {
  legend: string;
  options: { name: string; description?: string }[];
  selected: string[];
  onChange(next: string[]): void;
  locked?: Record<string, string>;
}) {
  const id = useId();
  return (
    <FieldGroup legend={legend} id={id}>
      {options.length === 0 && <p className="muted">Nothing to choose from.</p>}
      {options.map((o) => (
        <CheckField
          key={o.name}
          label={
            <>
              <code>{o.name}</code>
              {o.name in locked && <span className="hint"> ({locked[o.name]})</span>}
              {o.description && <span className="hint"> {o.description}</span>}
            </>
          }
        >
          <input
            type="checkbox"
            checked={selected.includes(o.name)}
            disabled={o.name in locked}
            onChange={(e) => onChange(e.target.checked ? [...selected, o.name].sort() : selected.filter((n) => n !== o.name))}
          />
        </CheckField>
      ))}
    </FieldGroup>
  );
}

export const diff = (before: string[], after: string[]) => ({
  added: after.filter((x) => !before.includes(x)),
  removed: before.filter((x) => !after.includes(x)),
});

export const names = (list: string[]): ReactNode =>
  list.map((n, i) => (
    <span key={n}>
      {i > 0 && ', '}
      <code>{n}</code>
    </span>
  ));

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
export { plural };

/** The admin API through the signed-in caller's token. */
export function useAdmin() {
  const { call, sub } = useAuth();
  const get = useCallback(<T,>(path: string) => call<T>(`/admin${path}`), [call]);
  const send = useCallback(
    <T,>(method: string, path: string, body?: unknown) => call<T>(`/admin${path}`, { method, body: body ?? undefined }),
    [call],
  );
  return { get, send, me: sub };
}

export interface PermissionInfo {
  name: string;
  description: string;
  reserved: boolean;
  /** `everyone` (a default grant) and `exclusions` (roles excluding it) are absent from older responses. */
  usage: { roles: number; users: number; routes: number; everyone?: boolean; exclusions?: number };
}
export interface RoleInfo {
  name: string;
  description: string;
  permissions: string[];
  /** Permissions the role's members never hold, whatever grants them (docs/design/equipment.md §2). */
  exclusions?: string[];
  protected: boolean;
  memberCount: number;
}
/** GET /admin/roles: the roles, and the default grants every signed-in user holds. */
export interface RolesResponse {
  roles: RoleInfo[];
  everyone?: { permissions: string[] };
}

/** Neither can be default-granted or excluded (the API refuses both). */
export const notDefaultable = (name: string) => name === 'admin' || name === 'authenticated';
