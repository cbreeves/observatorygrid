// SPDX-License-Identifier: Apache-2.0
import type { ReactNode } from 'react';
import { INSTITUTION_KINDS, OBSERVATION_KINDS, POSITIONS, RESEARCH_AREAS, type ApplicationForm } from '../../../shared/researcher-application';
import { countryName } from './countries';
import { OBSERVER_VISIBLE_FIELDS } from '../legal/researcherNotice';

const NONE = 'Not provided';

function Link({ url }: { url: string }) {
  return <a href={url} target="_blank" rel="noopener noreferrer">{url}</a>;
}

/**
 * Exactly the 👁 fields (design §2), in the notice's order, as a matched observer sees them in a request pop-up (§9.1).
 * Reviewers-only fields (supervisor, notes) and the account email are never passed in or shown.
 */
export default function ObserverPreview({ form, name }: { form: ApplicationForm; name: string }) {
  const values: Record<(typeof OBSERVER_VISIBLE_FIELDS)[number], ReactNode> = {
    'Institution or organisation': form.institution || NONE,
    'Kind of institution': INSTITUTION_KINDS[form.institutionKind],
    Country: countryName(form.country),
    'Department, group or project': form.department || NONE,
    'Institution website': form.institutionWebsite ? <Link url={form.institutionWebsite} /> : NONE,
    Position: POSITIONS[form.position],
    Title: form.title || NONE,
    'ORCID iD': form.orcid ? <Link url={`https://orcid.org/${form.orcid}`} /> : NONE,
    'Links to your work': form.links.length ? (
      <ul>{form.links.map((l) => <li key={l}><Link url={l} /></li>)}</ul>
    ) : NONE,
    'Research areas': form.researchAreas.map((a) => RESEARCH_AREAS[a]).join(', '),
    'Near-term goals': <span className="preserve">{form.nearTermGoals}</span>,
    'Long-term goals': <span className="preserve">{form.longTermGoals}</span>,
    'Kinds of observations you expect to request': form.observationKinds?.length
      ? form.observationKinds.map((k) => OBSERVATION_KINDS[k]).join(', ')
      : NONE,
  };
  return (
    <section className="observer-preview" aria-label="What observers see">
      <h3>{name}</h3>
      <dl>
        {OBSERVER_VISIBLE_FIELDS.map((label) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{values[label]}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
