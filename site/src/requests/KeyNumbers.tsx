// SPDX-License-Identifier: Apache-2.0
import type { CapabilitySummary } from '../../../shared/equipment';

/** The few capability numbers a commitment shares with the researcher (docs/design/science-requests.md §2 decision 3). */
export default function KeyNumbers({ summary }: { summary: CapabilitySummary }) {
  const rows: [string, string][] = [
    ['Focal length', `${summary.effectiveFocalLengthMm.toFixed(0)} mm, f/${summary.focalRatio.toFixed(1)}`],
    ['Image scale', `${summary.imageScaleArcsecPerPx.toFixed(2)} ″/px`],
    ['Field of view', `${summary.fovArcmin.width.toFixed(1)} × ${summary.fovArcmin.height.toFixed(1)} ′`],
    ['Camera', summary.colour === 'mono' ? 'Monochrome' : 'Colour'],
    ['Filters', summary.filters.length ? summary.filters.join(', ') : 'None'],
  ];
  return (
    <dl className="capability">
      {rows.map(([k, v]) => (
        <div key={k}><dt>{k}</dt><dd>{v}</dd></div>
      ))}
    </dl>
  );
}
