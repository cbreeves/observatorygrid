// SPDX-License-Identifier: Apache-2.0
// A uPlot chart. uPlot (MIT) is imported only here, which only the lazy admin chunk reaches.
import { useEffect, useRef } from 'react';
import uPlot from 'uplot';
import 'uplot/dist/uPlot.min.css';

export interface SeriesSpec {
  label: string;
  color: string;
  /** Line style, so series differ by more than colour. */
  dash?: number[];
  kind?: 'line' | 'bars';
  /** Unit shown after the value in the hover readout. */
  unit?: string;
}

interface Props {
  title: string;
  xLabel: string;
  yLabel: string;
  /** x (epoch seconds) first, then one array per series. null is a gap. */
  data: (number | null)[][];
  series: SeriesSpec[];
  /** Draw the x axis in UTC instead of the browser's time zone. */
  utc?: boolean;
  height?: number;
}

const AXIS = '#bdc3c7';
const GRID = 'rgba(189,195,199,0.15)';

const fmt = (v: number | null | undefined, unit?: string) =>
  v == null ? '—' : `${Number.isInteger(v) ? v.toLocaleString() : v.toLocaleString(undefined, { maximumFractionDigits: 1 })}${unit ? ` ${unit}` : ''}`;

export default function Chart({ title, xLabel, yLabel, data, series, utc, height = 260 }: Props) {
  const host = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const width = Math.max(el.clientWidth, 320);
    const axis = { stroke: AXIS, grid: { stroke: GRID, width: 1 }, ticks: { stroke: GRID, width: 1 } };
    const opts: uPlot.Options = {
      title,
      width,
      height,
      ...(utc ? { tzDate: (ts: number) => uPlot.tzDate(new Date(ts * 1000), 'UTC') } : {}),
      cursor: { drag: { x: false, y: false } },
      legend: { live: true },
      scales: { x: { time: true }, y: { range: (_u, _min, max) => [0, Math.max(max * 1.1, 1)] } },
      axes: [
        { ...axis, label: xLabel, labelSize: 22, size: 44 },
        { ...axis, label: yLabel, labelSize: 22, size: 64 },
      ],
      series: [
        {},
        ...series.map((s): uPlot.Series => ({
          label: s.label,
          stroke: s.color,
          fill: s.kind === 'bars' ? s.color : undefined,
          width: 2,
          dash: s.dash,
          spanGaps: false,
          points: { show: false },
          paths: s.kind === 'bars' ? uPlot.paths.bars?.({ size: [0.85, 60] }) : undefined,
          value: (_u, v) => fmt(v, s.unit),
        })),
      ],
    };
    const plot = new uPlot(opts, data as uPlot.AlignedData, el);
    const resize = new ResizeObserver(() => plot.setSize({ width: Math.max(el.clientWidth, 320), height }));
    resize.observe(el);
    return () => {
      resize.disconnect();
      plot.destroy();
    };
  }, [title, xLabel, yLabel, data, series, utc, height]);

  return <div ref={host} className="usage-chart" role="img" aria-label={title} />;
}
