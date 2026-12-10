// SPDX-License-Identifier: Apache-2.0
// The accepted Observation License of a response (docs/design/request-responses.md §3, §9.1): version, date,
// grantees, and the text of that version.
import { OBSERVATION_LICENSE } from '../../../shared/legal/observationLicense';
import type { LicenseRecord as Record } from '../../../shared/responses';
import { instantText } from './format';

export default function LicenseRecord({ license }: { license?: Record }) {
  if (!license) return <p className="muted">No license was recorded.</p>;
  const current = license.version === OBSERVATION_LICENSE.version;
  return (
    <>
      <dl className="facts">
        <dt>Version</dt><dd>{license.version}</dd>
        <dt>Accepted</dt><dd>{instantText(license.acceptedAt)}</dd>
        <dt>Licensed to</dt>
        <dd>{license.grantees.researcherName}{license.grantees.institution ? `, ${license.grantees.institution}` : ''}</dd>
      </dl>
      {current ? (
        <details>
          <summary>Read the license text (version {license.version})</summary>
          <p className="preserve">{OBSERVATION_LICENSE.text}</p>
        </details>
      ) : (
        <p className="muted">The text of version {license.version} is kept with the response record; the current version is {OBSERVATION_LICENSE.version}.</p>
      )}
    </>
  );
}
