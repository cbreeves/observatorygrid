// SPDX-License-Identifier: Apache-2.0
// The public Observation License page (docs/design/request-responses.md §9): the module's text, version and date.
import { OBSERVATION_LICENSE } from '../../../shared/legal/observationLicense';
import { usePageTitle } from '../usePageTitle';

const effective = new Intl.DateTimeFormat('en-US', { dateStyle: 'long', timeZone: 'UTC' }).format(
  new Date(OBSERVATION_LICENSE.effective),
);

export default function ObservationLicensePage() {
  usePageTitle('Observation License');
  const [title, ...paragraphs] = OBSERVATION_LICENSE.text.split(/\n{2,}/);
  return (
    <article className="page legal">
      <h1>{title}</h1>
      <p className="muted">Version {OBSERVATION_LICENSE.version}, effective {effective}</p>
      {paragraphs.map((p, i) => <p key={i}>{p}</p>)}
    </article>
  );
}
