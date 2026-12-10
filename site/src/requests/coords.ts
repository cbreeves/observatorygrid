// SPDX-License-Identifier: Apache-2.0
// Coordinate input for the request wizard: degrees or sexagesimal, and pasted lat/lon lines.

const NUM = /\d+(?:\.\d+)?/g;

/** Splits "−12 30 15", "12d30m15s", "+12:30:15" into [sign, d, m, s]; undefined when it is not a number or minutes/seconds are out of range. */
function parts(text: string): { sign: 1 | -1; v: number; sexagesimal: boolean } | undefined {
  const s = text.trim().replace(/−/g, '-');
  if (!s || !/^[+-]?[\d\s.:dhmsDHMS°'′"″]+$/.test(s)) return undefined;
  const nums = s.match(NUM);
  if (!nums || nums.length > 3) return undefined;
  const [d, m = '0', sec = '0'] = nums;
  if (Number(m) >= 60 || Number(sec) >= 60) return undefined;
  if (nums.length > 1 && (d.includes('.') || (nums.length === 3 && m.includes('.')))) return undefined; // only the last part may have decimals
  const v = Number(d) + Number(m) / 60 + Number(sec) / 3600;
  return { sign: s.startsWith('-') ? -1 : 1, v, sexagesimal: nums.length > 1 };
}

/** Declination in degrees: "-12.5", "-12 30 00", "-12:30:00" or "-12d30m00s". NaN when it is not valid. */
export function parseDec(text: string): number {
  const p = parts(text);
  if (!p || /h/i.test(text)) return NaN;
  const deg = p.sign * p.v;
  return deg >= -90 && deg <= 90 ? deg : NaN;
}

/**
 * Right ascension in degrees. A plain number is degrees (0 up to 360); sexagesimal ("10 01 30", "10:01:30",
 * "10h01m30s") is hours, as astronomers write it, unless it says "d" or "°".
 */
export function parseRa(text: string): number {
  const p = parts(text);
  if (!p || p.sign < 0 || text.trim().startsWith('+')) return NaN;
  const hours = p.sexagesimal ? !/[d°]/i.test(text) : /h/i.test(text);
  const deg = hours ? p.v * 15 : p.v;
  return deg >= 0 && deg < 360 ? deg : NaN;
}

/** A degrees value as typed back into a field: trimmed to 6 places. */
export const degText = (x: number): string => String(Math.round(x * 1e6) / 1e6);

export interface PathParse {
  points: { lat: number; lon: number }[];
  /** 1-based line numbers that are not "lat, lon" pairs. */
  badLines: number[];
}

/** One "lat, lon" pair per line (comma, semicolon, tab or spaces between); blank lines are ignored. */
export function parsePath(text: string): PathParse {
  const points: PathParse['points'] = [];
  const badLines: number[] = [];
  text.split(/\r?\n/).forEach((line, i) => {
    if (!line.trim()) return;
    const f = line.trim().split(/\s*[,;\t]\s*|\s+/);
    const lat = f.length === 2 ? Number(f[0]) : NaN;
    const lon = f.length === 2 ? Number(f[1]) : NaN;
    if (Number.isFinite(lat) && Number.isFinite(lon)) points.push({ lat, lon });
    else badLines.push(i + 1);
  });
  return { points, badLines };
}
