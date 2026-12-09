// Admin changes are audited or undone (docs/design/authorization.md §12).
//
// Some changes are made in Cognito first and recorded afterwards, in one
// DynamoDB transaction (the audit entry, tokensValidAfter, the version bump).
// auditOrUndo retries that write; if it still fails, it applies the inverse
// Cognito change, so nothing takes effect without an audit entry.
import { HttpError } from './http.ts';

/** Waits; setTimeout in production, a recorder in tests. */
export type Sleep = (ms: number) => Promise<void>;

export const sleep: Sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Waits between attempts: three attempts over about two seconds. */
export const RETRY_DELAYS_MS: readonly number[] = [500, 1500];

const errName = (err: unknown) => (err instanceof Error && err.name ? err.name : 'Error');

/** Runs `fn`, retrying with backoff while `retryable(err)`; the last error is thrown. */
export async function retried<T>(fn: () => Promise<T>, wait: Sleep, retryable: (err: unknown) => boolean = () => true): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (attempt >= RETRY_DELAYS_MS.length || !retryable(err)) throw err;
      await wait(RETRY_DELAYS_MS[attempt]);
    }
  }
}

export const NOT_APPLIED = 'The change could not be recorded in the audit log, so it was undone. Nothing changed; try again.';

export interface AuditOrUndo {
  /** The audited write (writeWithAudit and whatever goes with it). */
  write: () => Promise<unknown>;
  /** The inverse of the Cognito change already applied; throws if any of it failed. */
  undo: () => Promise<void>;
  wait: Sleep;
  /** For the error log: the action and ids (a sub, role name or application id); never an email, name or username. */
  context: Record<string, string>;
  /** What an admin must do by hand if the undo fails; shown to the caller and logged. No personal data beyond a sub. */
  manualFix: string;
  /** Errors not retried; default: all are retried. */
  retryable?: (err: unknown) => boolean;
  /** Errors passed on as they are, without undoing (the caller handles them). */
  passThrough?: (err: unknown) => boolean;
}

/**
 * Records a Cognito change that has already been applied. On success the change
 * stands. If the write still fails after retries, the change is undone and the
 * request fails with 500 `not_applied`; if the undo fails too, an error is
 * logged with what is left and the request fails with 500 `partially_applied`.
 */
export async function auditOrUndo(o: AuditOrUndo): Promise<void> {
  try {
    await retried(o.write, o.wait, (err) => !o.passThrough?.(err) && (o.retryable?.(err) ?? true));
    return;
  } catch (writeError) {
    if (o.passThrough?.(writeError)) throw writeError;
    try {
      await o.undo();
    } catch (undoError) {
      console.error('audit: change not recorded and not undone; fix by hand', {
        ...o.context,
        writeError: errName(writeError),
        undoError: undoError instanceof UndoFailed ? undoError.steps : errName(undoError),
        left: o.manualFix,
      });
      throw new HttpError(
        500,
        'partially_applied',
        `The change could not be recorded in the audit log, and undoing it failed. ${o.manualFix}`,
      );
    }
    console.error('audit: change not recorded; undone', { ...o.context, writeError: errName(writeError) });
    throw new HttpError(500, 'not_applied', NOT_APPLIED);
  }
}

/**
 * Runs every step of an undo, even after one fails, and throws once at the end
 * naming the steps that failed (by their labels, which carry no personal data).
 */
export async function undoAll(steps: readonly { label: string; run: () => Promise<unknown> }[]): Promise<void> {
  const failed: string[] = [];
  for (const step of steps) {
    try {
      await step.run();
    } catch (err) {
      failed.push(`${step.label} (${errName(err)})`);
    }
  }
  if (failed.length) throw new UndoFailed(failed);
}

/** The steps of an undo that failed, each "<label> (<error name>)". */
export class UndoFailed extends Error {
  readonly steps: readonly string[];
  constructor(steps: readonly string[]) {
    super(`undo failed: ${steps.join('; ')}`);
    this.name = 'UndoFailed';
    this.steps = steps;
  }
}
