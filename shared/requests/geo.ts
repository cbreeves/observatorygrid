// SPDX-License-Identifier: Apache-2.0
// Great-circle geometry for occultation paths and region boxes (docs/design/science-requests.md §3.4), on a
// spherical Earth of mean radius 6371.0 km (error under 0.5% against the ellipsoid: fine for path widths).
import type { GeoPoint, Region } from './types.ts';

export const EARTH_RADIUS_KM = 6371.0;
const RAD = Math.PI / 180;

type V3 = [number, number, number];
const unit = (p: GeoPoint): V3 => {
  const lat = p.lat * RAD, lon = p.lon * RAD;
  return [Math.cos(lat) * Math.cos(lon), Math.cos(lat) * Math.sin(lon), Math.sin(lat)];
};
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: V3) => Math.sqrt(dot(a, a));
/** Angle between unit vectors, stable for small and large angles. */
const angle = (a: V3, b: V3) => Math.atan2(norm(cross(a, b)), dot(a, b));

/** Great-circle distance between two points, km (haversine-equivalent). */
export function distanceKm(a: GeoPoint, b: GeoPoint): number {
  return EARTH_RADIUS_KM * angle(unit(a), unit(b));
}

/**
 * Distance from `p` to the shortest great-circle arc from `a` to `b`, km: the cross-track distance when the
 * foot of the perpendicular lies on the arc, else the distance to the nearer end.
 */
export function distanceToSegmentKm(p: GeoPoint, a: GeoPoint, b: GeoPoint): number {
  const P = unit(p), A = unit(a), B = unit(b);
  const n = cross(A, B);
  const nLen = norm(n);
  const toEnds = Math.min(angle(P, A), angle(P, B));
  if (nLen < 1e-12) return EARTH_RADIUS_KM * toEnds; // a and b coincide (or are antipodal: not a path)
  const N: V3 = [n[0] / nLen, n[1] / nLen, n[2] / nLen];
  const sinXt = dot(P, N);
  // Foot of the perpendicular on the great circle through a and b.
  const F: V3 = [P[0] - sinXt * N[0], P[1] - sinXt * N[1], P[2] - sinXt * N[2]];
  const fLen = norm(F);
  if (fLen < 1e-12) return EARTH_RADIUS_KM * toEnds; // p is a pole of the circle: every point is 90° away
  const Fu: V3 = [F[0] / fLen, F[1] / fLen, F[2] / fLen];
  const onArc = Math.abs(angle(A, Fu) + angle(Fu, B) - angle(A, B)) < 1e-9;
  return EARTH_RADIUS_KM * (onArc ? Math.abs(Math.asin(Math.max(-1, Math.min(1, sinXt)))) : toEnds);
}

/** Distance from `p` to a centre line of one or more points (segments between consecutive points), km. */
export function distanceToLineKm(p: GeoPoint, line: readonly GeoPoint[]): number {
  if (line.length === 0) return Infinity;
  if (line.length === 1) return distanceKm(p, line[0]!);
  let best = Infinity;
  for (let i = 0; i + 1 < line.length; i++) best = Math.min(best, distanceToSegmentKm(p, line[i]!, line[i + 1]!));
  return best;
}

/** Whether `p` is inside the box; `lonMin > lonMax` wraps across the antimeridian. Edges are inside. */
export function inRegion(p: GeoPoint, r: Region): boolean {
  if (p.lat < r.latMin || p.lat > r.latMax) return false;
  return r.lonMin <= r.lonMax ? p.lon >= r.lonMin && p.lon <= r.lonMax : p.lon >= r.lonMin || p.lon <= r.lonMax;
}
