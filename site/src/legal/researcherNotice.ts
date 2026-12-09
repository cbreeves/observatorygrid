// Version of the Researcher Privacy Notice. The API compares the accepted version against its own
// configured value (docs/design/researcher-applications.md §9). A version ending in "-draft" is not in effect.

export const RESEARCHER_NOTICE: { version: string; effective: string | null } = {
  version: '2026-12-09',
  /** ISO date the notice takes effect; null until approved (T-023). */
  effective: '2026-12-09',
};

export const isDraftVersion = (version: string): boolean => version.endsWith('-draft');

/** Fields of an application that observers may see (👁 in the design, §2). */
export const OBSERVER_VISIBLE_FIELDS = [
  'Institution or organisation',
  'Kind of institution',
  'Country',
  'Department, group or project',
  'Institution website',
  'Position',
  'Title',
  'ORCID iD',
  'Links to your work',
  'Research areas',
  'Near-term goals',
  'Long-term goals',
  'Kinds of observations you expect to request',
] as const;

/** Fields only reviewers see (§2). */
export const REVIEWER_ONLY_FIELDS = ['Supervisor or PI', 'Anything else reviewers should know'] as const;
