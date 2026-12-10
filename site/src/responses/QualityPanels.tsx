// SPDX-License-Identifier: Apache-2.0
// The calibration panel and the request-fit checklist of the analysis (docs/design/frame-analysis.md §3.4, §3.5, §7).
// Both are plain text first: the coverage bars are decoration (aria-hidden) beside the same numbers in words.
import type { AnalysisReport, CalibrationCheck, CompletenessGroup, FitCoverage } from '../../../shared/responses';
import { Group, Stack, Tip } from '../ui';

const OUTCOME_TEXT = { pass: 'Pass', fail: 'Fail', unknown: 'Unknown' } as const;
const OUTCOME_BADGE = { pass: 'badge badge-good', fail: 'badge badge-over', unknown: 'badge' } as const;
const CHECK_TEXT: Record<CalibrationCheck['status'], string> = {
  matched: 'Matched', scalable: 'Scalable with a bias', 'not-needed': 'Not needed', mismatched: 'Does not fit', missing: 'Missing', unknown: 'Cannot be checked',
};
const STATE_TEXT = { complete: 'Complete', incomplete: 'Incomplete', unknown: 'Cannot be checked' } as const;
const CHECK_GOOD = new Set<CalibrationCheck['status']>(['matched', 'scalable', 'not-needed']);

export const groupLabel = (g: CompletenessGroup): string => {
  const bits = [g.target ?? 'Unnamed target', g.filter, g.binningFromHeader ? `bin ${g.binningFromHeader}` : null,
    g.exposureSecondsFromHeader === null ? null : `${g.exposureSecondsFromHeader} s`,
    g.temperatureCFromHeader === null ? null : `${g.temperatureCFromHeader} °C`, g.layout === 'cfa' ? 'CFA' : null];
  return bits.filter(Boolean).join(' · ');
};

function CheckLine({ name, c }: { name: string; c: CalibrationCheck }) {
  return (
    <li>
      <strong>{name}:</strong> <span className={CHECK_GOOD.has(c.status) ? 'badge badge-good' : 'badge badge-over'}>{CHECK_TEXT[c.status]}</span>
      {' '}{c.frames} frame{c.frames === 1 ? '' : 's'}{c.masters > 0 ? ` (${c.masters} master${c.masters === 1 ? '' : 's'})` : ''}
      {c.message ? `. ${c.message}` : ''}
    </li>
  );
}

export function CalibrationPanel({ groups }: { groups: CompletenessGroup[] }) {
  if (groups.length === 0) return null;
  return (
    <Group title={<>Calibration completeness <Tip term="calibration-completeness" /></>}>
      <Stack gap={3}>
        {groups.map((g, i) => (
          <section key={`${groupLabel(g)}-${i}`} aria-label={groupLabel(g)} data-testid="calibration-group">
            <h3>{groupLabel(g)} <span className="badge">{g.frames} light{g.frames === 1 ? '' : 's'}</span> <span className={g.status === 'complete' ? 'badge badge-good' : 'badge badge-over'}>{STATE_TEXT[g.status]}</span></h3>
            <ul className="plain-list">
              <CheckLine name="Darks" c={g.darks} />
              <CheckLine name="Flats" c={g.flats} />
              <CheckLine name="Dark-flats or bias for the flats" c={g.flatCalibration} />
            </ul>
            {g.fixes.length > 0 && (
              <>
                <p><strong>To fix:</strong></p>
                <ul>{g.fixes.map((f) => <li key={f}>{f}</li>)}</ul>
              </>
            )}
          </section>
        ))}
      </Stack>
    </Group>
  );
}

const at = (iso: string): string => iso.slice(0, 16).replace('T', ' ') + ' UTC';
export const coverageText = (c: FitCoverage): string => {
  const share = c.share === null ? 'no share (no observable time known)' : `${Math.round(c.share * 100)}% covered`;
  return `${share}: ${Math.round(c.coveredMinutes)} of ${Math.round(c.basisMinutes)} min, longest continuous stretch ${Math.round(c.longestContinuousMinutes)} min, ${c.frames} frame${c.frames === 1 ? '' : 's'}.`;
};

function CoverageBar({ c }: { c: FitCoverage }) {
  const share = c.share === null ? 0 : Math.max(0, Math.min(1, c.share));
  return (
    <div className="coverage-bar" aria-hidden="true"><div className="coverage-fill" style={{ width: `${share * 100}%` }} /></div>
  );
}

export function FitReport({ report }: { report: AnalysisReport }) {
  return (
    <Group title={<>Does this fit the request? <Tip term="request-fit" /></>}>
      <Stack gap={3}>
        <p data-testid="fit-outcome">Overall: <span className={OUTCOME_BADGE[report.outcome]}>{OUTCOME_TEXT[report.outcome]}</span>
          {report.excluded.frames > 0 ? ` ${report.excluded.frames} frame${report.excluded.frames === 1 ? '' : 's'} with a quality flag ${report.excluded.frames === 1 ? 'was' : 'were'} left out.` : ''}</p>
        <ul className="plain-list" aria-label="Request checks">
          {report.checks.map((c, i) => (
            <li key={`${c.key}-${c.target}-${c.window}-${i}`}>
              <span className={OUTCOME_BADGE[c.outcome]}>{OUTCOME_TEXT[c.outcome]}</span> {c.reason}
            </li>
          ))}
        </ul>
        {report.coverage.length > 0 && (
          <div>
            <h3>Coverage</h3>
            <ul className="plain-list" aria-label="Coverage per window">
              {report.coverage.map((c, i) => (
                <li key={`${c.target}-${c.window}-${i}`} data-testid="coverage-item">
                  <strong>{c.target}, {c.window === null ? 'night' : `window ${c.window + 1}`}</strong> ({at(c.startUtc)} to {at(c.endUtc)})
                  <CoverageBar c={c} />
                  <p>{coverageText(c)}</p>
                  {c.gaps.length > 0 && (
                    <p>Gaps: {c.gaps.map((g) => `${at(g.startUtc)} to ${at(g.endUtc)} (${Math.round(g.minutes)} min)`).join('; ')}{c.gapsTruncated ? '; more not listed' : ''}.</p>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}
        {report.integration.length > 0 && (
          <div>
            <h3>Integration</h3>
            <ul className="plain-list">
              {report.integration.map((x, i) => (
                <li key={`${x.target}-${x.filter}-${i}`}>
                  {x.target ?? 'No target'}{x.filter ? `, ${x.filter}` : ''}: {x.usableFrames} usable of {x.frames} frames
                  {x.integrationSecondsFromHeader === null ? '' : `, ${(x.integrationSecondsFromHeader / 60).toFixed(1)} min total`}
                  {x.excludedFrames > 0 ? `, ${x.excludedFrames} flagged` : ''}.
                </li>
              ))}
            </ul>
          </div>
        )}
        {report.consistency.length > 0 && (
          <div>
            <h3>Header findings</h3>
            <ul>{report.consistency.map((f) => <li key={f.code}>{f.message} ({f.count} frame{f.count === 1 ? '' : 's'})</li>)}</ul>
          </div>
        )}
      </Stack>
    </Group>
  );
}
