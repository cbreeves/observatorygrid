// SPDX-License-Identifier: Apache-2.0
import type { ApplicationForm } from '../../../shared/researcher-application';

/** The form as typed: every value a string or a list of strings. Lives in component state only. */
export interface Draft {
  institution: string;
  institutionKind: string;
  country: string;
  department: string;
  institutionWebsite: string;
  position: string;
  title: string;
  orcid: string;
  supervisor: string;
  links: [string, string, string];
  researchAreas: string[];
  nearTermGoals: string;
  longTermGoals: string;
  observationKinds: string[];
  notesForReviewers: string;
}

export const emptyDraft = (): Draft => ({
  institution: '', institutionKind: '', country: '', department: '', institutionWebsite: '', position: '', title: '',
  orcid: '', supervisor: '', links: ['', '', ''], researchAreas: [], nearTermGoals: '', longTermGoals: '',
  observationKinds: [], notesForReviewers: '',
});

export function draftFrom(form: ApplicationForm): Draft {
  const d = emptyDraft();
  return {
    ...d,
    institution: form.institution ?? '',
    institutionKind: form.institutionKind,
    country: form.country,
    department: form.department ?? '',
    institutionWebsite: form.institutionWebsite ?? '',
    position: form.position,
    title: form.title ?? '',
    orcid: form.orcid ?? '',
    supervisor: form.supervisor ?? '',
    links: [form.links[0] ?? '', form.links[1] ?? '', form.links[2] ?? ''],
    researchAreas: [...form.researchAreas],
    nearTermGoals: form.nearTermGoals,
    longTermGoals: form.longTermGoals,
    observationKinds: [...(form.observationKinds ?? [])],
    notesForReviewers: form.notesForReviewers ?? '',
  };
}
