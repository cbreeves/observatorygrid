// Details the Terms of Service and Privacy Policy depend on. Fill in the
// placeholders before publishing; every page reads them from here.

export const LEGAL = {
  /** Effective date shown on both documents (ISO 8601). Bump when either changes. */
  effective: '2026-12-10',
  /** Where privacy requests, deletion help, and legal notices go. */
  contactEmail: 'privacy@observatorygrid.space',
  /** Jurisdiction whose law governs the Terms, for example "the State of Colorado". */
  governingLaw: 'the State of Georgia',
} as const;

export const effectiveDate = new Intl.DateTimeFormat('en-US', { dateStyle: 'long', timeZone: 'UTC' }).format(
  new Date(LEGAL.effective),
);
