// SPDX-License-Identifier: Apache-2.0
import type { CapabilitySummary } from '../../../shared/equipment';

const known = (x: unknown): x is number => typeof x === 'number';

/**
 * The capability numbers a commitment shares with the researcher (docs/design/science-requests.md §2 decision 3):
 * what their commitments table shows (view.ts trainText), and the focal length.
 */
export default function KeyNumbers({ summary }: { summary: CapabilitySummary }) {
  const rows: [string, string][] = [
    ['Focal length', `${summary.effectiveFocalLengthMm.toFixed(0)} mm, f/${summary.focalRatio.toFixed(1)}`],
    ['Image scale', `${summary.imageScaleArcsecPerPx.toFixed(2)} ″/px`],
    ['Field of view', `${summary.fovArcmin.width.toFixed(1)} × ${summary.fovArcmin.height.toFixed(1)} ′`],
    ['Camera', summary.colour === 'mono' ? 'Monochrome' : 'Colour'],
    ['Filters', summary.filters.length ? summary.filters.join(', ') : 'None'],
    [
      'Timing',
      summary.timing.class === 'unknown' ? 'Unknown' : `${summary.timing.class}${known(summary.timing.accuracyMs) ? `, ±${summary.timing.accuracyMs} ms` : ''}`,
    ],
  ];
  if (known(summary.limitingMagnitude.value)) rows.push(['Limiting magnitude', `about ${summary.limitingMagnitude.value.toFixed(1)}`]);
  if (summary.spectroscopy !== 'none') rows.push(['Spectrograph', `R ${summary.spectroscopy.resolvingPower}`]);
  return (
    <dl className="capability">
      {rows.map(([k, v]) => (
        <div key={k}><dt>{k}</dt><dd>{v}</dd></div>
      ))}
    </dl>
  );
}
