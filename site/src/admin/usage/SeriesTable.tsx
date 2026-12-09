// SPDX-License-Identifier: Apache-2.0
// The text alternative to a chart (docs/design/help.md §5): the same numbers as a table, one
// disclosure control (a keyboard-reachable <details>) after the chart.
import { formatTime } from './model';

interface Props {
  /** Names the chart, e.g. "Page views and visits". */
  title: string;
  /** Heading of the first column, e.g. "Date (UTC)". */
  xLabel: string;
  /** x (epoch seconds) first, then one array per column, as given to the chart. */
  data: (number | null)[][];
  columns: string[];
  /** Draw the x column as a UTC date instead of a date and time in `zone`. */
  utc?: boolean;
  zone?: string;
}

export default function SeriesTable({ title, xLabel, data, columns, utc, zone }: Props) {
  const [x = [], ...ys] = data;
  const when = (s: number | null) => (s == null ? '—' : utc ? new Date(s * 1000).toISOString().slice(0, 10) : formatTime(s, zone));
  return (
    <details className="usage-data">
      <summary>Data table: {title}</summary>
      <table className="table">
        <caption>{title}</caption>
        <thead>
          <tr>
            <th scope="col">{xLabel}</th>
            {columns.map((c) => (
              <th key={c} scope="col" className="num">
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {x.map((t, i) => (
            <tr key={i}>
              <th scope="row">{when(t)}</th>
              {ys.map((y, j) => (
                <td key={columns[j]} className="num">
                  {y[i] == null ? '—' : (y[i] as number).toLocaleString()}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}
