// SPDX-License-Identifier: Apache-2.0
// The light-curve chart (docs/design/photometry.md §4; T-105): uPlot (MIT), loaded only with the photometry view.
// Points with error bars, excluded points in grey, the request's windows shaded. The chart is a picture: its data
// table and its zoom buttons (PhotometryResults) are the keyboard and screen-reader way in.
import { useEffect, useRef } from 'react';
import uPlot from 'uplot';
import 'uplot/dist/uPlot.min.css';
import type { PlotData, Range } from './photometryTable';

interface Props {
  title: string;
  xLabel: string;
  yLabel: string;
  data: PlotData;
  /** 'check' plots the check-star curve instead of the target. */
  kind: 'target' | 'check';
  reversed: boolean;
  /** The visible x range, or null for all of it. */
  view: Range | null;
  height?: number;
}

const USED = '#5dade2';
const EXCLUDED = '#7f8c8d';
const CHECK = '#f5b041';
const AXIS = '#bdc3c7';
const GRID = 'rgba(189,195,199,0.15)';
const WINDOW = 'rgba(93,173,226,0.14)';

export default function LightCurveChart({ title, xLabel, yLabel, data, kind, reversed, view, height = 300 }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const plot = useRef<uPlot | null>(null);
  const viewRef = useRef(view);
  viewRef.current = view;

  useEffect(() => {
    const el = host.current;
    if (!el) return undefined;
    const width = Math.max(el.clientWidth, 320);
    const axis = { stroke: AXIS, grid: { stroke: GRID, width: 1 }, ticks: { stroke: GRID, width: 1 } };
    const dot = (color: string): uPlot.Series.Points => ({ show: true, size: 5, fill: color, stroke: color });
    const series: uPlot.Series[] = kind === 'target'
      ? [{}, { label: 'Used', stroke: USED, width: 0, paths: () => null, points: dot(USED) }, { label: 'Excluded', stroke: EXCLUDED, width: 0, paths: () => null, points: dot(EXCLUDED) }]
      : [{}, { label: 'Check star', stroke: CHECK, width: 0, paths: () => null, points: dot(CHECK) }];
    const values: (number | null)[][] = kind === 'target' ? [data.x, data.used, data.excluded] : [data.x, data.check];
    const opts: uPlot.Options = {
      title,
      width,
      height,
      cursor: { drag: { x: false, y: false } },
      legend: { live: false },
      scales: {
        x: { time: false },
        y: { dir: reversed ? -1 : 1, range: (_u, lo, hi) => { const pad = Math.max((hi - lo) * 0.1, 1e-3); return [lo - pad, hi + pad]; } },
      },
      axes: [
        { ...axis, label: xLabel, labelSize: 22, size: 44 },
        { ...axis, label: yLabel, labelSize: 22, size: 64 },
      ],
      series,
      hooks: {
        drawClear: [(u) => {
          const { ctx } = u;
          ctx.save();
          ctx.fillStyle = WINDOW;
          for (const [a, b] of data.windows) {
            const x0 = Math.max(u.valToPos(a, 'x', true), u.bbox.left);
            const x1 = Math.min(u.valToPos(b, 'x', true), u.bbox.left + u.bbox.width);
            if (x1 > x0) ctx.fillRect(x0, u.bbox.top, x1 - x0, u.bbox.height);
          }
          ctx.restore();
        }],
        draw: [(u) => {
          if (kind !== 'target') return;
          const { ctx } = u;
          ctx.save();
          ctx.strokeStyle = USED;
          ctx.lineWidth = 1;
          ctx.beginPath();
          for (let i = 0; i < data.x.length; i += 1) {
            const v = data.used[i];
            const e = data.err[i];
            if (v === null || e === null) continue;
            const px = u.valToPos(data.x[i], 'x', true);
            ctx.moveTo(px, u.valToPos(v - e, 'y', true));
            ctx.lineTo(px, u.valToPos(v + e, 'y', true));
          }
          ctx.stroke();
          ctx.restore();
        }],
      },
    };
    const p = new uPlot(opts, values as uPlot.AlignedData, el);
    plot.current = p;
    if (viewRef.current) p.setScale('x', { min: viewRef.current[0], max: viewRef.current[1] });
    const resize = new ResizeObserver(() => p.setSize({ width: Math.max(el.clientWidth, 320), height }));
    resize.observe(el);
    return () => {
      resize.disconnect();
      p.destroy();
      plot.current = null;
    };
  }, [title, xLabel, yLabel, data, kind, reversed, height]);

  useEffect(() => {
    const p = plot.current;
    if (!p) return;
    const [min, max] = view ?? [data.x[0] ?? 0, data.x[data.x.length - 1] ?? 1];
    p.setScale('x', { min, max });
  }, [view, data]);

  return <div ref={host} className="lightcurve-chart" role="img" aria-label={title} />;
}
