// Researcher applications (docs/design/researcher-applications.md): the lifecycle
// rules (§3), as pure functions. The form's fields, lists, limits and validation
// (§2) live in shared/researcher-application.ts, used by the API and the site.

// ------------------------------------------------------------ lifecycle (§3)

export type ApplicationStatus = 'pending' | 'approved' | 'rejected' | 'withdrawn';

/** What a rejected applicant may do next; set by the reviewer, changeable later (T-018). */
export type Resubmission = { option: 'edit' } | { option: 'after'; after: string } | { option: 'banned' };

/** The lifecycle facts of one application. */
export interface ApplicationState {
  id: string;
  status: ApplicationStatus;
  /** ISO time of the first submission; orders a user's applications. */
  createdAt: string;
  /** Present when status is `rejected`. */
  resubmission?: Resubmission;
}

export interface NextSteps {
  canSubmitNew: boolean;
  canEdit: boolean;
  canWithdraw: boolean;
  /** ISO time a new application may be submitted from, while a waiting period runs; otherwise null. */
  canSubmitAfter: string | null;
  banned: boolean;
  isResearcher: boolean;
}

const newestFirst = (a: ApplicationState, b: ApplicationState) => b.createdAt.localeCompare(a.createdAt);

/** The user's latest application, or undefined. */
export function currentApplication<T extends ApplicationState>(apps: readonly T[]): T | undefined {
  return [...apps].sort(newestFirst)[0];
}

/**
 * The latest rejected application. Bans and waiting periods are taken from it,
 * not from the latest application, so withdrawing a later one can't get around them.
 */
export function latestRejection<T extends ApplicationState>(apps: readonly T[]): T | undefined {
  return [...apps].sort(newestFirst).find((a) => a.status === 'rejected');
}

export function isBanned(apps: readonly ApplicationState[]): boolean {
  return latestRejection(apps)?.resubmission?.option === 'banned';
}

/** The end of a running waiting period, or null. */
export function waitingUntil(apps: readonly ApplicationState[], now: Date): string | null {
  const r = latestRejection(apps)?.resubmission;
  return r?.option === 'after' && Date.parse(r.after) > now.getTime() ? r.after : null;
}

/** May the user edit and resubmit their current application? Only when its rejection allows it. */
export function canEdit(apps: readonly ApplicationState[], isResearcher: boolean): boolean {
  const current = currentApplication(apps);
  return !isResearcher && current?.status === 'rejected' && current.resubmission?.option === 'edit';
}

/**
 * May the user submit a new application? Not while one is pending, when
 * banned, during a waiting period, when already a researcher, or when the
 * current rejection asks for an edit of the same application instead.
 */
export function canSubmitNew(apps: readonly ApplicationState[], isResearcher: boolean, now: Date): boolean {
  if (isResearcher || isBanned(apps) || waitingUntil(apps, now)) return false;
  const current = currentApplication(apps);
  if (current?.status === 'pending') return false;
  if (canEdit(apps, isResearcher)) return false;
  return true;
}

export function canSubmitAfter(apps: readonly ApplicationState[], isResearcher: boolean, now: Date): string | null {
  return isResearcher || isBanned(apps) ? null : waitingUntil(apps, now);
}

export function nextSteps(apps: readonly ApplicationState[], isResearcher: boolean, now: Date): NextSteps {
  return {
    canSubmitNew: canSubmitNew(apps, isResearcher, now),
    canEdit: canEdit(apps, isResearcher),
    canWithdraw: currentApplication(apps)?.status === 'pending',
    canSubmitAfter: canSubmitAfter(apps, isResearcher, now),
    banned: isBanned(apps),
    isResearcher,
  };
}
