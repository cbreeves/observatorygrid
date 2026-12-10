// SPDX-License-Identifier: Apache-2.0
// The checklist of one train–site pair: every requirement with a pass, fail or unknown icon and its reason; each
// unknown with a fix link into /equipment (docs/design/science-requests.md §5).
import { Link } from 'react-router';
import type { GlossaryKey } from '../help/glossary';
import { Tip } from '../ui/Tip';
import { ICON, ICON_WORD, fixLink, fixText } from './format';
import type { PairView } from './types';

const LABELS: Record<string, string> = {
  visibility: 'Visible', filters: 'Filters', mono: 'Monochrome camera', imageScale: 'Image scale', fovMin: 'Field of view',
  apertureMin: 'Aperture', limitingMag: 'Limiting magnitude', timing: 'Timing', maxExposure: 'Exposure length',
  frameRate: 'Frame rate', globalShutter: 'Global shutter', video: 'Video', spectroscopy: 'Spectroscopy',
  nonSidereal: 'Non-sidereal tracking', autoguiding: 'Autoguiding', unattended: 'Unattended operation',
  skyQuality: 'Sky quality', mpcCode: 'MPC observatory code', aavsoCode: 'AAVSO observer code',
  occultationPath: 'Occultation path', region: 'Region', availability: 'Availability',
};

export default function Checklist({ pair, returnTo, label }: { pair: PairView; returnTo: string; label: string }) {
  return (
    <section aria-label={label} className="checklist">
      <h3>{label}</h3>
      <ul className="plain-list">
        {pair.results.map((r) => (
          <li key={r.key} data-outcome={r.outcome}>
            <span role="img" aria-label={ICON_WORD[r.outcome]}>{ICON[r.outcome]}</span>{' '}
            <strong>{LABELS[r.key] ?? r.key}</strong>{' '}<Tip term={`req-${r.key}` as GlossaryKey} />
            {r.strength === 'preferred' && <span className="hint"> (preferred) <Tip term="hard-preferred" /></span>}: {r.reason}
            {r.fix && r.outcome !== 'pass' && (
              <> <Link to={fixLink(r.fix, returnTo)}>{fixText(r.fix)}</Link></>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
