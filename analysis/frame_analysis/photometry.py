# SPDX-License-Identifier: Apache-2.0
"""Differential aperture photometry (docs/design/photometry.md §3): the measurement engine, with no I/O. The task
(frame_analysis.photometry_task) reads and calibrates the frames, and writes what this module computes.

photutils is not used: it needs scipy, whose wheels bundle libquadmath (LGPL-2.1-or-later), outside the allow-list
(CLAUDE.md rule 1; T-080 log). Apertures, annuli and registration are written here with numpy, and stars are found
with the analysis's own detector (frame_analysis.stats).

One **series** is the light curve of one target in one filter. For each series:

1. **Image.** Mono frames are used as they are; an RGB frame's green plane; a CFA mosaic's green channel (the mean of
   its two green sub-lattices, half the sensor's resolution) or, when the mosaic's pattern is unknown, the 2×2
   superpixel. Which one is stated in the output (`measuredOn`).
2. **Reference.** The best frame (most stars, then smallest FWHM, no quality flag) is plate-solved; the target's
   pixel comes from that solution. Its detected stars are the comparison candidates: unsaturated (peak below
   SATURATION_FRACTION of the saturation level), not near the edge, no neighbour within NEIGHBOUR_FWHM × FWHM, and
   within ENSEMBLE_MAG_RANGE magnitudes of the target (catalogue comparison stars, matched by position, are
   candidates whatever their brightness). At most MAX_CANDIDATES, the closest in brightness first.
3. **Per frame.** Stars are found and the frame is registered to the reference by a similarity transform (shift,
   rotation, scale; a meridian flip's 180° turn included). Every candidate and the target are measured in circular
   apertures of RADIUS_FACTORS × the frame's FWHM, with the background from a sigma-clipped annulus beyond the
   largest aperture. Errors: the CCD equation, var = F/g + N_ap σ_bg² (1 + N_ap/N_ann), with g the header's gain
   (e⁻/ADU) when there is one, else estimated from the calibrated sky (sky ÷ σ_sky², Poisson-limited), else 1;
   the method is labelled (`errorModel`). Peaks are read from the uncalibrated pixels for the saturation check.
4. **Ensemble and aperture.** For each aperture factor: candidates saturated in any usable frame, or not measured
   in every usable frame, are dropped; then the most variable star (robust scatter of its flux against the sum of
   the others) is removed while its scatter exceeds REJECT_FACTOR × the median scatter, down to MIN_ENSEMBLE; at
   most MAX_ENSEMBLE stars are kept (the steadiest). The factor whose target light curve has the lowest
   point-to-point scatter is chosen (insensitive to slow changes such as a transit or a variable's trend).
5. **Results.** Relative flux (target ÷ ensemble sum, normalized to the median over usable frames), differential
   magnitude, both with errors; a check star (the steadiest candidate left out of the ensemble, else the steadiest
   member against the rest); and, when catalogue magnitudes in the frame's band exist for ensemble stars,
   magnitudes on the catalogue's zero point (no colour transformation: `transformed: false`).

Frames carrying a quality flag (clouds, trail, elongated, drift, focus, duplicate), frames whose target is
saturated, and frames that could not be registered are kept but excluded, with the reasons.
"""
from __future__ import annotations

import math
import re
from dataclasses import dataclass, field
from typing import Any

import numpy as np

from . import stats

#: Aperture radii, in units of the frame's FWHM (design §3: 1.0–3.0 × FWHM).
RADIUS_FACTORS = (1.0, 1.5, 2.0, 2.5, 3.0)
#: The annulus starts this many FWHM out (beyond the largest aperture) and is at least ANNULUS_MIN_WIDTH_PX wide.
ANNULUS_INNER_FWHM = 3.5
ANNULUS_WIDTH_FWHM = 2.5
ANNULUS_MIN_WIDTH_PX = 6.0
ANNULUS_CLIP_SIGMA = 3.0
#: A candidate with another detected star closer than this (in FWHM) is left out.
NEIGHBOUR_FWHM = 5.0
#: Peaks at or above this share of the saturation level count as saturated (design §3: 80 %).
SATURATION_FRACTION = 0.8
#: Candidates within this many magnitudes of the target (design §3: ±2 mag).
ENSEMBLE_MAG_RANGE = 2.0
MIN_ENSEMBLE, MAX_ENSEMBLE, MAX_CANDIDATES = 3, 20, 40
#: Variable-star rejection: the worst star goes while its scatter is above this × the median (and above the floor).
REJECT_FACTOR = 2.5
REJECT_FLOOR = 0.002
#: Registration: the brightest stars of each frame, matched within this many pixels; at least MIN_MATCHED pairs.
MATCH_STARS = 40
MATCH_TOLERANCE_PX = 2.0
MIN_MATCHED = 4
#: Header gains outside this range (e⁻/ADU) are ignored; so are estimates.
GAIN_RANGE = (0.01, 100.0)
MAD_TO_SIGMA = 1.4826
MAG_PER_LN = 2.5 / math.log(10.0)  # 1.0857: σ_mag = MAG_PER_LN × σ_F / F

#: Exclusion reasons of a frame (rows' `excluded`): the quality flags, and the photometry's own.
QUALITY_EXCLUSIONS = ("clouds", "trail", "elongated", "drift", "focus", "duplicate")
OWN_EXCLUSIONS = ("not-registered", "target-saturated", "target-not-measured", "no-time", "unreadable")


# ------------------------------------------------------------------------------------------ the image


def photometry_image(pixels: np.ndarray, layout: str, pattern: str | None) -> tuple[np.ndarray, int, str]:
    """(the 2-D image measured, samples averaged per pixel, `measuredOn`) for calibrated or raw PIXELS."""
    if layout == "rgb" and pixels.ndim == 3:
        return pixels[1].astype(np.float32, copy=False), 1, "green-plane"
    if layout != "cfa":
        return pixels.astype(np.float32, copy=False), 1, "image"
    h, w = (pixels.shape[0] // 2) * 2, (pixels.shape[1] // 2) * 2
    p = pixels[:h, :w].astype(np.float32, copy=False)
    lattices = [p[0::2, 0::2], p[0::2, 1::2], p[1::2, 0::2], p[1::2, 1::2]]
    greens = [i for i, c in enumerate((pattern or "").upper()[:4]) if c == "G"] if pattern else []
    if len(greens) == 2:
        return ((lattices[greens[0]] + lattices[greens[1]]) * np.float32(0.5)).astype(np.float32), 2, "green-channel"
    return (sum(lattices, np.zeros_like(lattices[0])) * np.float32(0.25)).astype(np.float32), 4, "superpixel"


def peak_image(pixels: np.ndarray, layout: str, pattern: str | None) -> np.ndarray:
    """The uncalibrated pixels in the photometry image's geometry, taking the brightest sample of each block (the
    saturation check must see the brightest sensor pixel, not an average)."""
    if layout == "rgb" and pixels.ndim == 3:
        return pixels[1]
    if layout != "cfa":
        return pixels
    h, w = (pixels.shape[0] // 2) * 2, (pixels.shape[1] // 2) * 2
    p = pixels[:h, :w]
    return np.maximum(np.maximum(p[0::2, 0::2], p[0::2, 1::2]), np.maximum(p[1::2, 0::2], p[1::2, 1::2]))


# ------------------------------------------------------------------------------------------ apertures


def _box(img: np.ndarray, x: float, y: float, r: float) -> tuple[slice, slice] | None:
    h, w = img.shape
    x0, x1 = int(math.floor(x - r - 1)), int(math.ceil(x + r + 1)) + 1
    y0, y1 = int(math.floor(y - r - 1)), int(math.ceil(y + r + 1)) + 1
    if x0 < 0 or y0 < 0 or x1 > w or y1 > h:
        return None
    return slice(y0, y1), slice(x0, x1)


def aperture_sum(img: np.ndarray, x: float, y: float, r: float) -> tuple[float, float]:
    """(sum, area) in a circle of radius R about (X, Y), pixel centres at integers. Edge pixels are weighted by the
    share of the pixel inside (linear in the distance, exact for a straight edge); NaN when the circle leaves the
    image or covers a masked (NaN) pixel."""
    box = _box(img, x, y, r)
    if box is None:
        return float("nan"), float("nan")
    cut = img[box]
    yy, xx = np.mgrid[box[0], box[1]]
    weight = np.clip(r + 0.5 - np.hypot(xx - x, yy - y), 0.0, 1.0)
    inside = weight > 0
    values = cut[inside]
    if not np.isfinite(values).all():
        return float("nan"), float("nan")
    return float(np.sum(values.astype(np.float64) * weight[inside])), float(np.sum(weight))


def annulus(img: np.ndarray, x: float, y: float, r_in: float, r_out: float) -> tuple[float, float, int]:
    """(background per pixel, its σ per pixel, pixels used) from the annulus, sigma-clipped about the median."""
    box = _box(img, x, y, r_out)
    if box is None:
        return float("nan"), float("nan"), 0
    yy, xx = np.mgrid[box[0], box[1]]
    d = np.hypot(xx - x, yy - y)
    v = img[box][(d >= r_in) & (d <= r_out)].astype(np.float64)
    v = v[np.isfinite(v)]
    for _ in range(5):
        if v.size < 8:
            break
        med = float(np.median(v))
        sd = float(np.median(np.abs(v - med))) * MAD_TO_SIGMA
        if sd <= 0:
            break
        keep = np.abs(v - med) <= ANNULUS_CLIP_SIGMA * sd
        if keep.all():
            break
        v = v[keep]
    if v.size < 8:
        return float("nan"), float("nan"), int(v.size)
    return float(np.median(v)), float(np.std(v)), int(v.size)


def annulus_radii(fwhm: float) -> tuple[float, float]:
    r_in = ANNULUS_INNER_FWHM * fwhm + 1.0
    return r_in, r_in + max(ANNULUS_MIN_WIDTH_PX, ANNULUS_WIDTH_FWHM * fwhm)


def centroid(img: np.ndarray, x: float, y: float, r: float, background: float) -> tuple[float, float] | None:
    """Flux-weighted centroid within R of (X, Y) after removing BACKGROUND; None when there is no signal."""
    box = _box(img, x, y, r)
    if box is None:
        return None
    yy, xx = np.mgrid[box[0], box[1]]
    v = np.nan_to_num(img[box].astype(np.float64) - background)
    v[np.hypot(xx - x, yy - y) > r] = 0.0
    v[v < 0] = 0.0
    total = float(v.sum())
    if not total > 0:
        return None
    return float((v * xx).sum() / total), float((v * yy).sum() / total)


# ------------------------------------------------------------------------------------------ registration


def _similarity(src: np.ndarray, dst: np.ndarray) -> np.ndarray:
    """Least-squares (a, b, tx, ty) with dst = [[a, −b], [b, a]] src + t, as a 2×3 matrix."""
    n = src.shape[0]
    m = np.zeros((2 * n, 4))
    m[0::2, 0], m[0::2, 1], m[0::2, 2] = src[:, 0], -src[:, 1], 1.0
    m[1::2, 0], m[1::2, 1], m[1::2, 3] = src[:, 1], src[:, 0], 1.0
    p, *_ = np.linalg.lstsq(m, dst.reshape(-1), rcond=None)
    a, b, tx, ty = p
    return np.array([[a, -b, tx], [b, a, ty]])


def transform(matrix: np.ndarray, xy: np.ndarray) -> np.ndarray:
    return xy @ matrix[:, :2].T + matrix[:, 2]


def _pairs(a: np.ndarray, b: np.ndarray, tol: float) -> tuple[np.ndarray, np.ndarray]:
    """Mutual nearest neighbours of A and B closer than TOL: index arrays into A and B."""
    if a.size == 0 or b.size == 0:
        return np.empty(0, int), np.empty(0, int)
    d = np.hypot(a[:, None, 0] - b[None, :, 0], a[:, None, 1] - b[None, :, 1])
    ia = np.argmin(d, axis=1)
    ib = np.argmin(d, axis=0)
    keep = (ib[ia] == np.arange(a.shape[0])) & (d[np.arange(a.shape[0]), ia] < tol)
    return np.nonzero(keep)[0], ia[keep]


@dataclass(frozen=True)
class Registration:
    matrix: np.ndarray  # reference pixel → this frame's pixel
    matched: int
    rms_px: float


def register(ref_xy: np.ndarray, xy: np.ndarray, center: tuple[float, float],
             tol: float = MATCH_TOLERANCE_PX) -> Registration | None:
    """The similarity transform taking the reference's star positions REF_XY onto this frame's XY (both brightest
    first). Offsets are voted for with the frame as it is and turned by 180° about CENTER (a meridian flip), then
    refined by least squares on the matched pairs."""
    ref, cur = ref_xy[:MATCH_STARS], xy[:MATCH_STARS]
    if ref.shape[0] < MIN_MATCHED or cur.shape[0] < MIN_MATCHED:
        return None
    c = np.asarray(center, dtype=float)
    best: tuple[int, np.ndarray] | None = None
    for turn in (1.0, -1.0):
        moved = (cur - c) * turn + c  # the frame's stars in the reference's orientation, up to a shift
        offsets = (ref[:, None, :] - moved[None, :, :]).reshape(-1, 2)
        d = np.hypot(offsets[:, None, 0] - offsets[None, :, 0], offsets[:, None, 1] - offsets[None, :, 1])
        votes = (d < tol).sum(axis=1)
        i = int(np.argmax(votes))
        if best is None or votes[i] > best[0]:
            shift = np.median(offsets[d[i] < tol], axis=0)
            # ref ≈ turn (cur − c) + c + shift  ⇔  cur ≈ turn (ref − c − shift) + c
            inverse = np.array([[turn, 0.0, c[0] - turn * (c[0] + shift[0])],
                                [0.0, turn, c[1] - turn * (c[1] + shift[1])]])
            best = (int(votes[i]), inverse)
    assert best is not None
    if best[0] < MIN_MATCHED:
        return None
    matrix = best[1]
    for _ in range(3):
        ia, ib = _pairs(transform(matrix, ref), cur, 2 * tol)
        if ia.size < MIN_MATCHED:
            return None
        matrix = _similarity(ref[ia], cur[ib])
    ia, ib = _pairs(transform(matrix, ref), cur, tol)
    if ia.size < MIN_MATCHED:
        return None
    residual = transform(matrix, ref[ia]) - cur[ib]
    return Registration(matrix, int(ia.size), float(np.sqrt(np.mean(np.sum(residual ** 2, axis=1)))))


def identity() -> np.ndarray:
    return np.array([[1.0, 0.0, 0.0], [0.0, 1.0, 0.0]])


# ------------------------------------------------------------------------------------------ the reference


@dataclass
class Candidate:
    x: float
    y: float
    #: Reference flux in a 2 × FWHM aperture (ADU), for brightness ordering.
    flux: float
    #: Catalogue data when a comparison-star source matched it: {source, auid, label, raDeg, decDeg, bands}.
    catalog: dict[str, Any] | None = None


@dataclass
class Reference:
    """Positions in the reference frame's photometry image: the target, then the candidates."""
    target_xy: tuple[float, float]
    candidates: list[Candidate]
    match_xy: np.ndarray
    fwhm: float
    center: tuple[float, float]
    target_flux: float

    @property
    def positions(self) -> np.ndarray:
        return np.array([self.target_xy, *[(c.x, c.y) for c in self.candidates]], dtype=float).reshape(-1, 2)


class NoReference(Exception):
    """Why a series has no usable reference; `code` is a short reason."""

    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code, self.message = code, message


def _fwhm_of(field: stats.StarField) -> float | None:
    values = [s.fwhm for s in field.stars if not s.saturated and math.isfinite(s.fwhm)]
    return float(np.median(values)) if values else None


def _flux(img: np.ndarray, x: float, y: float, r: float, fwhm: float) -> float:
    r_in, r_out = annulus_radii(fwhm)
    bg, _, _ = annulus(img, x, y, r_in, r_out)
    s, area = aperture_sum(img, x, y, r)
    return s - bg * area if math.isfinite(s) and math.isfinite(bg) else float("nan")


def build_reference(image: np.ndarray, peaks: np.ndarray, saturation: float, target_xy: tuple[float, float],
                    catalog: list[tuple[float, float, dict[str, Any]]] | None = None) -> Reference:
    """The reference: the target at TARGET_XY (from the plate solution) and the comparison candidates. CATALOG:
    catalogue comparison stars as (x, y, data) in this image's pixels."""
    field = stats.find_stars(image, saturation)
    fwhm = _fwhm_of(field)
    if fwhm is None or len(field.stars) < MIN_MATCHED:
        raise NoReference("too-few-stars", "The reference frame has too few stars to measure.")
    h, w = image.shape
    tx, ty = target_xy
    _, r_out = annulus_radii(fwhm)
    margin = r_out + 2.0 + 0.05 * min(h, w)  # room for drift
    if not (r_out + 1 <= tx < w - r_out - 1 and r_out + 1 <= ty < h - r_out - 1):
        raise NoReference("target-outside", "The target is not in the reference frame, or too close to its edge.")
    target_flux = _flux(image, tx, ty, 2.0 * fwhm, fwhm)
    stars = [s for s in field.stars if math.isfinite(s.x) and math.isfinite(s.y)]
    xy = np.array([(s.x, s.y) for s in stars], dtype=float)
    limit = SATURATION_FRACTION * saturation
    near = NEIGHBOUR_FWHM * fwhm

    def ok(x: float, y: float) -> bool:
        if not (margin <= x < w - margin and margin <= y < h - margin):
            return False
        if math.hypot(x - tx, y - ty) < max(near, r_out + 2.0):
            return False
        d = np.hypot(xy[:, 0] - x, xy[:, 1] - y)
        if np.count_nonzero(d < near) > 1:  # itself, and another
            return False
        cut = peaks[int(y) - 3:int(y) + 4, int(x) - 3:int(x) + 4]
        return bool(cut.size) and float(np.nanmax(cut)) < limit

    matched_catalog: dict[int, dict[str, Any]] = {}
    for cx, cy, data in catalog or []:
        if xy.size == 0:
            break
        d = np.hypot(xy[:, 0] - cx, xy[:, 1] - cy)
        i = int(np.argmin(d))
        if d[i] <= max(2.0, fwhm) and i not in matched_catalog:
            matched_catalog[i] = data
    out: list[Candidate] = []
    for i, s in enumerate(stars):
        if not ok(s.x, s.y):
            continue
        f = _flux(image, s.x, s.y, 2.0 * fwhm, fwhm)
        if not (math.isfinite(f) and f > 0):
            continue
        if i not in matched_catalog and target_flux > 0:
            if abs(-2.5 * math.log10(f / target_flux)) > ENSEMBLE_MAG_RANGE:
                continue
        out.append(Candidate(s.x, s.y, f, matched_catalog.get(i)))
    ref_mag = target_flux if target_flux > 0 else float(np.median([c.flux for c in out])) if out else 1.0
    out.sort(key=lambda c: (c.catalog is None, abs(math.log(c.flux / ref_mag))))
    out = out[:MAX_CANDIDATES]
    order = np.argsort([-s.flux for s in stars], kind="stable")
    match_xy = xy[order][:MATCH_STARS] if xy.size else np.empty((0, 2))
    return Reference((tx, ty), out, match_xy, fwhm, ((w - 1) / 2.0, (h - 1) / 2.0), target_flux)


# ------------------------------------------------------------------------------------------ per frame


@dataclass
class FrameMeasure:
    """One frame: star 0 is the target, then the reference's candidates, in its order."""
    ok: bool
    reason: str | None = None
    fwhm: float | None = None
    background: float | None = None
    background_noise: float | None = None
    target_xy: tuple[float, float] | None = None
    matched: int = 0
    flux: np.ndarray = field(default_factory=lambda: np.empty((0, 0)))  # (stars, radii)
    var: np.ndarray = field(default_factory=lambda: np.empty((0, 0)))
    peak: np.ndarray = field(default_factory=lambda: np.empty(0))  # (stars,) uncalibrated ADU
    saturation: float = float("inf")
    gain: float = 1.0
    error_model: str = "assumed-gain-1"


def effective_gain(header_gain: float | None, combined: int, sky: float | None, sky_noise: float | None,
                   bias_removed: bool) -> tuple[float, str]:
    """(gain per photometry-image ADU, how it was found). Averaging N samples multiplies the effective gain by N."""
    lo, hi = GAIN_RANGE
    if header_gain is not None and math.isfinite(header_gain) and lo <= header_gain <= hi:
        return header_gain * combined, "ccd-equation-header-gain"
    if bias_removed and sky and sky_noise and sky > 0 and sky_noise > 0:
        g = sky / (sky_noise ** 2)  # Poisson sky: σ² = sky / g (photometry-image units: already includes N)
        if lo <= g <= hi * combined:
            return g, "poisson-background-estimate"
    return float(combined), "assumed-gain-1"


def measure_frame(image: np.ndarray, peaks: np.ndarray, saturation: float, ref: Reference, *,
                  header_gain: float | None = None, combined: int = 1, bias_removed: bool = False,
                  is_reference: bool = False) -> FrameMeasure:
    """Every star of REF measured in this frame (IMAGE calibrated, PEAKS uncalibrated, same geometry)."""
    field = stats.find_stars(image, saturation)
    fwhm = _fwhm_of(field)
    if fwhm is None:
        return FrameMeasure(False, "not-registered")
    if is_reference:
        reg = Registration(identity(), len(field.stars), 0.0)
    else:
        xy = np.array([(s.x, s.y) for s in sorted(field.stars, key=lambda s: -s.flux)], dtype=float).reshape(-1, 2)
        found = register(ref.match_xy, xy, ref.center)
        if found is None:
            return FrameMeasure(False, "not-registered", fwhm=fwhm)
        reg = found
    pos = transform(reg.matrix, ref.positions)
    r_in, r_out = annulus_radii(fwhm)
    # Residual shift: the median of the candidates' centroid offsets (the target may be too faint to centroid).
    shifts = []
    for x, y in pos[1:]:
        bg, _, _ = annulus(image, x, y, r_in, r_out)
        c = centroid(image, x, y, max(2.0, fwhm), bg) if math.isfinite(bg) else None
        if c is not None:
            shifts.append((c[0] - x, c[1] - y))
    if len(shifts) >= 3:
        s = np.median(np.array(shifts), axis=0)
        if math.hypot(*s) < fwhm:
            pos = pos + s
    n = pos.shape[0]
    flux = np.full((n, len(RADIUS_FACTORS)), np.nan)
    var = np.full_like(flux, np.nan)
    peak = np.full(n, np.nan)
    tbg = tnoise = None
    gain, model = 1.0, "assumed-gain-1"
    for i, (x, y) in enumerate(pos):
        bg, sd, nbg = annulus(image, x, y, r_in, r_out)
        if i == 0:
            tbg, tnoise = (bg if math.isfinite(bg) else None), (sd if math.isfinite(sd) else None)
            gain, model = effective_gain(header_gain, combined, tbg, tnoise, bias_removed)
        if not (math.isfinite(bg) and nbg > 0):
            continue
        for k, f in enumerate(RADIUS_FACTORS):
            total, area = aperture_sum(image, x, y, f * fwhm)
            if not math.isfinite(total):
                continue
            flux[i, k] = total - bg * area
            var[i, k] = max(flux[i, k], 0.0) / gain + area * sd ** 2 * (1.0 + area / nbg)
        box = _box(peaks, x, y, 1.5 * fwhm)
        if box is not None:
            cut = peaks[box]
            peak[i] = float(np.nanmax(cut)) if np.isfinite(cut).any() else float("nan")
    return FrameMeasure(True, None, fwhm, tbg, tnoise, (float(pos[0, 0]), float(pos[0, 1])), reg.matched, flux,
                        var, peak, saturation, gain, model)


# ------------------------------------------------------------------------------------------ the series


def robust_scatter(x: np.ndarray) -> float:
    x = x[np.isfinite(x)]
    if x.size < 3:
        return float("nan")
    return float(np.median(np.abs(x - np.median(x)))) * MAD_TO_SIGMA


def point_to_point(x: np.ndarray) -> float:
    """Robust point-to-point scatter of a normalized series: insensitive to slow trends (a transit, a variable)."""
    x = x[np.isfinite(x)]
    if x.size < 4:
        return robust_scatter(x)
    d = np.diff(x)
    return float(np.median(np.abs(d - np.median(d)))) * MAD_TO_SIGMA / math.sqrt(2.0)


def select_ensemble(m: np.ndarray) -> tuple[list[int], np.ndarray]:
    """(the chosen columns of M (frames × candidates, fluxes), each candidate's scatter against the others)."""
    chosen = list(range(m.shape[1]))
    scatter = np.full(m.shape[1], np.nan)

    def update() -> None:
        total = m[:, chosen].sum(axis=1)
        for c in chosen:
            rest = total - m[:, c]
            rel = m[:, c] / rest
            med = np.median(rel)
            scatter[c] = robust_scatter(rel / med) if med > 0 else float("inf")

    update()
    while len(chosen) > MIN_ENSEMBLE and m.shape[0] >= 3:
        values = scatter[chosen]
        worst = chosen[int(np.nanargmax(values))]
        if not scatter[worst] > max(REJECT_FACTOR * float(np.nanmedian(values)), REJECT_FLOOR):
            break
        chosen.remove(worst)
        update()
    if len(chosen) > MAX_ENSEMBLE:
        chosen = sorted(chosen, key=lambda c: scatter[c])[:MAX_ENSEMBLE]
        update()
    return sorted(chosen), scatter


@dataclass
class SeriesResult:
    ok: bool
    reason: str | None = None
    message: str | None = None
    factor: float | None = None
    radius_index: int | None = None
    ensemble: list[int] = field(default_factory=list)  # candidate indices (0-based in ref.candidates)
    check: int | None = None
    check_in_ensemble: bool = False
    scatter: dict[str, float] = field(default_factory=dict)  # per factor: the target's point-to-point scatter
    candidate_scatter: list[float] = field(default_factory=list)
    used: list[bool] = field(default_factory=list)
    excluded: list[list[str]] = field(default_factory=list)
    rel: list[float | None] = field(default_factory=list)
    rel_err: list[float | None] = field(default_factory=list)
    diff_mag: list[float | None] = field(default_factory=list)
    diff_mag_err: list[float | None] = field(default_factory=list)
    target_flux: list[float | None] = field(default_factory=list)
    target_err: list[float | None] = field(default_factory=list)
    ensemble_flux: list[float | None] = field(default_factory=list)
    ensemble_err: list[float | None] = field(default_factory=list)
    target_peak: list[float | None] = field(default_factory=list)
    check_rel: list[float | None] = field(default_factory=list)
    mag: list[float | None] = field(default_factory=list)
    mag_err: list[float | None] = field(default_factory=list)
    check_mag: list[float | None] = field(default_factory=list)
    band: str | None = None
    zero_point_stars: list[int] = field(default_factory=list)
    rms: float | None = None


def _f(x: Any) -> float | None:
    try:
        v = float(x)
    except (TypeError, ValueError):
        return None
    return v if math.isfinite(v) else None


def catalog_mag(candidate: Candidate, band: str) -> tuple[float, float | None] | None:
    for b in (candidate.catalog or {}).get("bands", []):
        if b.get("band") == band and _f(b.get("mag")) is not None:
            return float(b["mag"]), _f(b.get("err"))
    return None


def solve_series(measures: list[FrameMeasure], flags: list[list[str]], ref: Reference,
                 band: str | None = None) -> SeriesResult:
    """The light curve from every frame's measurement. FLAGS: each frame's exclusions so far (quality flags, no
    time); frames are kept and marked. BAND: the catalogue band matching the frames' filter (None: no
    standardization)."""
    n = len(measures)
    nc = len(ref.candidates)
    excluded = [list(f) for f in flags]
    for i, m in enumerate(measures):
        if not m.ok:
            excluded[i].append(m.reason or "not-registered")
            continue
        if not np.isfinite(m.flux[0]).all():
            excluded[i].append("target-not-measured")
        elif math.isfinite(m.peak[0]) and m.peak[0] >= SATURATION_FRACTION * m.saturation:
            excluded[i].append("target-saturated")
    used = [not e for e in excluded]
    result = SeriesResult(ok=False, used=used, excluded=[sorted(set(e), key=_exclusion_order) for e in excluded])
    idx = [i for i in range(n) if used[i]]
    if not idx:
        result.reason, result.message = "no-usable-frames", "No frame could be used for photometry."
        return result
    if nc < MIN_ENSEMBLE:
        result.reason, result.message = "too-few-comparison-stars", (
            f"Fewer than {MIN_ENSEMBLE} comparison stars were found near the target's brightness.")
        return _fill_target_only(result, measures, None)
    flux = np.stack([measures[i].flux for i in idx])  # (frames, stars, radii)
    peaks = np.stack([measures[i].peak for i in idx])
    sat = np.array([measures[i].saturation for i in idx])
    saturated = np.any(peaks[:, 1:] >= SATURATION_FRACTION * sat[:, None], axis=0)
    best: tuple[float, int, list[int], np.ndarray] | None = None
    for k, factor in enumerate(RADIUS_FACTORS):
        cand = flux[:, 1:, k]
        good = [c for c in range(nc) if not saturated[c] and np.isfinite(cand[:, c]).all() and (cand[:, c] > 0).all()]
        target = flux[:, 0, k]
        if len(good) < MIN_ENSEMBLE or not np.isfinite(target).all():
            continue
        chosen, sc = select_ensemble(cand[:, good])
        ens = [good[j] for j in chosen]
        if len(ens) < MIN_ENSEMBLE:
            continue
        rel = target / cand[:, ens].sum(axis=1)
        med = np.median(rel)
        if not med > 0:
            continue
        p2p = point_to_point(rel / med)
        result.scatter[f"{factor:g}"] = p2p
        score = p2p if math.isfinite(p2p) else float("inf")
        full = np.full(nc, np.nan)
        full[good] = sc
        if best is None or score < best[0]:
            best = (score, k, ens, full)
    if best is None:
        result.reason, result.message = "too-few-comparison-stars", (
            f"Fewer than {MIN_ENSEMBLE} comparison stars stayed unsaturated and steady in every usable frame.")
        return _fill_target_only(result, measures, None)
    _, k, ens, cand_scatter = best
    result.ok, result.factor, result.radius_index, result.ensemble = True, RADIUS_FACTORS[k], k, ens
    result.candidate_scatter = [float(x) for x in cand_scatter]
    _fill(result, measures, ref, k, band)
    return result


def _exclusion_order(x: str) -> int:
    order = (*QUALITY_EXCLUSIONS, *OWN_EXCLUSIONS)
    return order.index(x) if x in order else len(order)


def _fill_target_only(result: SeriesResult, measures: list[FrameMeasure], k: int | None) -> SeriesResult:
    k = RADIUS_FACTORS.index(2.0) if k is None else k
    for m in measures:
        f = _f(m.flux[0, k]) if m.ok and m.flux.size else None
        v = _f(m.var[0, k]) if m.ok and m.var.size else None
        result.target_flux.append(f)
        result.target_err.append(math.sqrt(v) if v is not None and v >= 0 else None)
        result.target_peak.append(_f(m.peak[0]) if m.ok and m.peak.size else None)
        for name in ("ensemble_flux", "ensemble_err", "rel", "rel_err", "diff_mag", "diff_mag_err", "check_rel",
                     "mag", "mag_err", "check_mag"):
            getattr(result, name).append(None)
    result.radius_index, result.factor = k, RADIUS_FACTORS[k]
    return result


def _fill(result: SeriesResult, measures: list[FrameMeasure], ref: Reference, k: int, band: str | None) -> None:
    ens = result.ensemble
    nc = len(ref.candidates)
    # The check star: the steadiest good candidate outside the ensemble, else the steadiest member (against the rest).
    sc = result.candidate_scatter
    outside = [c for c in range(nc) if c not in ens and math.isfinite(sc[c])]
    if outside:
        result.check = min(outside, key=lambda c: sc[c])
    elif ens:
        result.check, result.check_in_ensemble = min(ens, key=lambda c: sc[c]), True
    zp_stars: list[int] = []
    if band:
        zp_stars = [c for c in ens if catalog_mag(ref.candidates[c], band) is not None]
    result.band = band if zp_stars else None
    result.zero_point_stars = zp_stars
    raw_rel: list[float | None] = []
    raw_check: list[float | None] = []
    for m in measures:
        t = _f(m.flux[0, k]) if m.ok and m.flux.size else None
        tv = _f(m.var[0, k]) if m.ok and m.var.size else None
        result.target_flux.append(t)
        result.target_err.append(math.sqrt(tv) if tv is not None and tv >= 0 else None)
        result.target_peak.append(_f(m.peak[0]) if m.ok and m.peak.size else None)
        e = ev = None
        if m.ok and m.flux.size:
            fl = m.flux[[c + 1 for c in ens], k]
            vv = m.var[[c + 1 for c in ens], k]
            if np.isfinite(fl).all() and np.isfinite(vv).all():
                e, ev = float(fl.sum()), float(vv.sum())
        result.ensemble_flux.append(e)
        result.ensemble_err.append(math.sqrt(ev) if ev is not None else None)
        raw_rel.append(t / e if t is not None and e and e > 0 else None)
        ch = None
        if result.check is not None and e and m.ok:
            cf = _f(m.flux[result.check + 1, k])
            if cf is not None:
                rest = e - cf if result.check_in_ensemble else e
                ch = cf / rest if rest > 0 else None
        raw_check.append(ch)
        mag = mag_err = check_mag = None
        if zp_stars and m.ok and t is not None and t > 0:
            zps, errs = [], []
            for c in zp_stars:
                cf = _f(m.flux[c + 1, k])
                cat = catalog_mag(ref.candidates[c], band or "")
                if cf is not None and cf > 0 and cat is not None:
                    zps.append(cat[0] + 2.5 * math.log10(cf))
                    errs.append(cat[1] if cat[1] is not None else 0.0)
            if zps:
                zp = float(np.mean(zps))
                zp_err = (float(np.std(zps, ddof=1)) / math.sqrt(len(zps)) if len(zps) > 1
                          else (errs[0] if errs else 0.0))
                mag = zp - 2.5 * math.log10(t)
                t_err = MAG_PER_LN * math.sqrt(tv) / t if tv is not None and tv >= 0 else 0.0
                mag_err = math.hypot(t_err, zp_err)
                if result.check is not None:
                    cf = _f(m.flux[result.check + 1, k])
                    if cf is not None and cf > 0:
                        check_mag = zp - 2.5 * math.log10(cf)
        result.mag.append(mag)
        result.mag_err.append(mag_err)
        result.check_mag.append(check_mag)
    used_rel = [r for r, u in zip(raw_rel, result.used) if u and r is not None]
    norm = float(np.median(used_rel)) if used_rel else None
    used_check = [r for r, u in zip(raw_check, result.used) if u and r is not None]
    check_norm = float(np.median(used_check)) if used_check else None
    for i, r in enumerate(raw_rel):
        t, te, e, ee = result.target_flux[i], result.target_err[i], result.ensemble_flux[i], result.ensemble_err[i]
        if r is None or not norm or t is None or e is None or t <= 0:
            for name in ("rel", "rel_err", "diff_mag", "diff_mag_err"):
                getattr(result, name).append(None)
        else:
            frac = math.hypot((te or 0.0) / t, (ee or 0.0) / e)
            result.rel.append(r / norm)
            result.rel_err.append(r / norm * frac)
            result.diff_mag.append(-2.5 * math.log10(r))
            result.diff_mag_err.append(MAG_PER_LN * frac)
        c = raw_check[i]
        result.check_rel.append(c / check_norm if c is not None and check_norm else None)
    rel_used = np.array([r for r, u in zip(result.rel, result.used) if u and r is not None], dtype=float)
    result.rms = float(np.std(rel_used)) if rel_used.size >= 2 else None


# ------------------------------------------------------------------------------------------ filters and bands


#: Header FILTER hints (normalized: lower case, letters and digits only) → (catalogue band, AAVSO filter code).
_FILTERS: dict[str, tuple[str, str]] = {
    **{k: ("V", "V") for k in ("v", "johnsonv", "bessellv", "jv", "vjohnson", "photometricv")},
    **{k: ("B", "B") for k in ("b", "johnsonb", "bessellb", "jb", "bjohnson", "photometricb")},
    **{k: ("Rc", "R") for k in ("r", "rc", "cousinsr", "johnsonr", "bessellr", "rcousins", "photometricr")},
    **{k: ("Ic", "I") for k in ("i", "ic", "cousinsi", "johnsoni", "besselli", "icousins", "photometrici")},
    **{k: ("V", "CV") for k in ("clear", "c", "none", "l", "lum", "luminance", "open", "empty", "nofilter",
                                "uvircut", "uvir", "cv")},
    **{k: ("V", "TG") for k in ("green", "g", "tg")},
    **{k: ("B", "TB") for k in ("blue", "tb")},
    **{k: ("Rc", "TR") for k in ("red", "tr")},
}


def band_for(filter_hint: str | None, layout: str) -> tuple[str | None, str | None]:
    """(catalogue band, AAVSO filter code) for a frame's FILTER hint and colour layout. A colour camera's green
    channel without a photometric filter is AAVSO's TG on the V zero point; a mono frame with no FILTER is clear
    (CV). Unknown filters: (None, None), no standardization."""
    key = re.sub(r"[^a-z0-9]", "", (filter_hint or "").lower())
    if layout in ("cfa", "rgb") and key in ("", "clear", "c", "none", "l", "lum", "luminance", "open", "empty",
                                            "nofilter", "uvircut", "uvir"):
        return "V", "TG"
    if key == "":
        return "V", "CV"
    return _FILTERS.get(key, (None, None))
