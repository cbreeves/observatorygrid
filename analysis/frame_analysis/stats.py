# SPDX-License-Identifier: Apache-2.0
"""Statistics per frame type (docs/design/frame-analysis.md §3), measured from the pixels only.

Built on numpy (and astropy for FITS/WCS elsewhere). photutils is not used: it requires scipy, whose wheels
bundle libquadmath (LGPL-2.1-or-later), which CLAUDE.md rule 1 excludes; see the T-080 log.

Star measurement (shared by FWHM, HFR, eccentricity, SNR and star count):
1. Background: a mesh of TILE×TILE tiles, each its sigma-clipped median and noise (3σ, MAD-based, 3 passes),
   bilinearly interpolated between tile centers; so vignetting and gradients don't become "stars". The frame's
   noise is the median of the tiles' noise.
2. Detection: the background-subtracted image smoothed with a Gaussian (σ = DETECT_SMOOTH_SIGMA px); local
   maxima within a (2·PEAK_RADIUS+1)² window, above DETECT_SIGMA × the smoothed noise, at least BOX px from an
   edge; the MAX_STARS brightest are measured (so the star count saturates there).
3. Each star: adaptive (Gaussian-weighted) second moments on a (2·BOX+1)² cutout, iterated to the fixed point
   where the weight matches the star; for a Gaussian star that gives its covariance exactly. FWHM = 2.3548 ×
   √(σ_major·σ_minor); eccentricity = √(1 − σ_minor²/σ_major²). Rejected as not a star: no convergence,
   σ < MIN_STAR_SIGMA (hot pixels, cosmic rays), σ > BOX/3, or SNR < MIN_STAR_SNR (noise peaks).
4. Flux in a circular aperture of radius 4σ (≥ 3 px), the local background already removed. HFR = the radius
   holding half of that flux (pixels split into HFR_SUBPIXELS² sub-pixels, cumulative profile interpolated
   linearly; for a Gaussian, FWHM/2).
   SNR = flux / √(flux/GAIN + n_pix·noise²) in ADU, with GAIN = 1 e⁻/ADU because the gain is not known
   from the pixels.
5. Stars with a peak at or above SATURATED_PEAK × saturation are counted but left out of the medians.
6. Elongation direction (T-099): each star's major-axis angle, counter-clockwise from +x (y up, FITS row order).
   Only when the median eccentricity of the unsaturated stars is at least ELONGATION_MIN_ECCENTRICITY (round
   stars have no direction) and there are at least ELONGATION_MIN_STARS of them: the mean of their doubled angles
   as unit vectors; its length (1: all parallel, 0: no common direction) must reach ELONGATION_MIN_COHERENCE for a
   direction to be reported (so coma or tilt, which vary across the field, give none).
   Bright-star flux (the transparency check): the median aperture flux of the BRIGHT_STARS brightest unsaturated
   stars. Clouds dim every star and the faint ones drop out, so a median over all detected stars could even rise.
7. Trails (T-099): trails.py, on the same background-subtracted image.
"""
from __future__ import annotations

import math
from dataclasses import dataclass

import numpy as np

TILE = 64
CLIP_SIGMA = 3.0
CLIP_PASSES = 3
DETECT_SIGMA = 5.0
DETECT_SMOOTH_SIGMA = 1.5
PEAK_RADIUS = 3
BOX = 15
MAX_STARS = 2000
MIN_STAR_SIGMA = 0.6  # px; FWHM ≈ 1.4 px
MIN_STAR_SNR = 5.0  # a 5σ smoothed noise peak can still pass detection; its measured SNR is low
SATURATED_PEAK = 0.95
GAIN = 1.0  # e⁻/ADU, assumed
FWHM_PER_SIGMA = 2.0 * math.sqrt(2.0 * math.log(2.0))  # 2.3548
HOT_PIXEL_SIGMA = 5.0  # dark frames: hot = above median + 5σ (design §3)
CORNER_FRACTION = 0.1  # flat frames: corner and center boxes are 10 % of the shorter side
STATS_SAMPLE = 4_000_000  # robust statistics use an evenly strided sample of at most this many pixels
MAD_TO_SIGMA = 1.4826
HFR_SUBPIXELS = 4  # each pixel split 4×4 for the half-flux radius
# The standard deviation of a normal distribution cut at ±3σ is 0.98658σ; clipped_stats divides by it.
CLIP_STD_CORRECTION = 1.0 / 0.98658
ELONGATION_MIN_ECCENTRICITY = 0.3
ELONGATION_MIN_STARS = 5
ELONGATION_MIN_COHERENCE = 0.5
BRIGHT_STARS = 20


# ---------------------------------------------------------------------------------------------- basic


def finite(a: np.ndarray) -> np.ndarray:
    return a[np.isfinite(a)]


def sample(a: np.ndarray) -> np.ndarray:
    """At most STATS_SAMPLE finite values, evenly strided (deterministic)."""
    flat = a.ravel()
    step = max(1, flat.size // STATS_SAMPLE)
    return finite(flat[::step]).astype(np.float64)


def clipped_stats(a: np.ndarray, sigma: float = CLIP_SIGMA, passes: int = 5) -> tuple[float, float]:
    """(median, standard deviation) after iterative sigma clipping about the median; at 3σ the standard deviation
    is corrected for the cut-off tails, so a normal distribution's σ comes back unbiased."""
    x = sample(a)
    if x.size == 0:
        return float("nan"), float("nan")
    for _ in range(passes):
        med = float(np.median(x))
        std = float(np.std(x))
        if std == 0:
            break
        keep = np.abs(x - med) <= sigma * std
        if keep.all():
            break
        x = x[keep]
    return float(np.median(x)), float(np.std(x)) * (CLIP_STD_CORRECTION if sigma == CLIP_SIGMA else 1.0)


def image_stats(pixels: np.ndarray, sample_type: str, saturation: float) -> dict:
    """Every analyzed frame; PIXELS is (h, w), or (3, h, w) for RGB (statistics over all three planes)."""
    v = finite(pixels)
    return {
        "width": int(pixels.shape[-1]),
        "height": int(pixels.shape[-2]),
        "sampleType": sample_type,
        "saturationAdu": float(saturation),
        "median": float(np.median(v)),
        "mean": float(np.mean(v, dtype=np.float64)),
        "std": float(np.std(v, dtype=np.float64)),
        "min": float(v.min()),
        "max": float(v.max()),
    }


# ---------------------------------------------------------------------------------------------- background


def _tile_size(h: int, w: int) -> int:
    return max(8, min(TILE, h, w))


def background(pixels: np.ndarray) -> tuple[np.ndarray, float, np.ndarray]:
    """(background map, frame noise, tile medians)."""
    h, w = pixels.shape
    t = _tile_size(h, w)
    ny, nx = max(1, h // t), max(1, w // t)
    th, tw = min(t, h), min(t, w)
    crop = pixels[: ny * th, : nx * tw].astype(np.float64)
    tiles = crop.reshape(ny, th, nx, tw).transpose(0, 2, 1, 3).reshape(ny, nx, th * tw).copy()
    for _ in range(CLIP_PASSES):
        med = np.nanmedian(tiles, axis=2, keepdims=True)
        mad = np.nanmedian(np.abs(tiles - med), axis=2, keepdims=True) * MAD_TO_SIGMA
        mad = np.where(mad > 0, mad, np.inf)
        tiles[np.abs(tiles - med) > CLIP_SIGMA * mad] = np.nan
    med = np.nanmedian(tiles, axis=2)
    noise = np.nanstd(tiles, axis=2)
    fill = float(np.nanmedian(med)) if np.isfinite(med).any() else 0.0
    med = np.where(np.isfinite(med), med, fill)
    frame_noise = float(np.nanmedian(noise)) if np.isfinite(noise).any() else 0.0
    bkg = _interp_axis(_interp_axis(med, h, th, 0), w, tw, 1)
    return bkg.astype(np.float32), frame_noise, med


def _interp_axis(grid: np.ndarray, n: int, tile: int, axis: int) -> np.ndarray:
    """Linear interpolation between tile centers along AXIS to N pixels (constant beyond the outer centers)."""
    g = grid.shape[axis]
    p = np.clip((np.arange(n) + 0.5) / tile - 0.5, 0, g - 1)
    i0 = np.floor(p).astype(int)
    i1 = np.minimum(i0 + 1, g - 1)
    wgt = p - i0
    shape = [1, 1]
    shape[axis] = n
    wgt = wgt.reshape(shape)
    return np.take(grid, i0, axis=axis) * (1 - wgt) + np.take(grid, i1, axis=axis) * wgt


# ---------------------------------------------------------------------------------------------- stars


def _gauss_kernel(sigma: float) -> np.ndarray:
    r = int(math.ceil(3 * sigma))
    x = np.arange(-r, r + 1, dtype=np.float64)
    k = np.exp(-0.5 * (x / sigma) ** 2)
    return k / k.sum()


def _convolve_axis(a: np.ndarray, k: np.ndarray, axis: int) -> np.ndarray:
    r = len(k) // 2
    pad = [(0, 0), (0, 0)]
    pad[axis] = (r, r)
    p = np.pad(a, pad, mode="edge")
    out = np.zeros_like(a)
    n = a.shape[axis]
    for i, kv in enumerate(k):
        out += kv * (p[i:i + n, :] if axis == 0 else p[:, i:i + n])
    return out


def _max_filter(a: np.ndarray, r: int) -> np.ndarray:
    out = a
    for axis in (0, 1):
        pad = [(0, 0), (0, 0)]
        pad[axis] = (r, r)
        p = np.pad(out, pad, mode="constant", constant_values=-np.inf)
        n = out.shape[axis]
        m = np.full_like(out, -np.inf)
        for i in range(2 * r + 1):
            m = np.maximum(m, p[i:i + n, :] if axis == 0 else p[:, i:i + n])
        out = m
    return out


@dataclass
class Star:
    x: float
    y: float
    sigma_major: float
    sigma_minor: float
    flux: float
    hfr: float
    snr: float
    peak: float  # including background, ADU
    saturated: bool
    angle: float = 0.0  # major axis, degrees counter-clockwise from +x, [0, 180)

    @property
    def fwhm(self) -> float:
        return FWHM_PER_SIGMA * math.sqrt(self.sigma_major * self.sigma_minor)

    @property
    def eccentricity(self) -> float:
        return math.sqrt(max(0.0, 1.0 - (self.sigma_minor / self.sigma_major) ** 2))


@dataclass
class StarField:
    background_median: float
    noise: float
    stars: list[Star]
    candidates: int
    trails: int = 0


def detect_candidates(resid: np.ndarray, noise: float) -> list[tuple[int, int, float]]:
    """(y, x, smoothed value) of local maxima above the threshold, brightest first, at most MAX_STARS."""
    h, w = resid.shape
    if noise <= 0 or h <= 2 * BOX or w <= 2 * BOX:
        return []
    k = _gauss_kernel(DETECT_SMOOTH_SIGMA)
    smooth = _convolve_axis(_convolve_axis(resid, k, 0), k, 1)
    threshold = DETECT_SIGMA * noise * float(np.sum(k**2))  # noise of the smoothed image
    peaks = (smooth >= _max_filter(smooth, PEAK_RADIUS)) & (smooth > threshold)
    peaks[:BOX, :] = peaks[-BOX:, :] = False
    peaks[:, :BOX] = peaks[:, -BOX:] = False
    ys, xs = np.nonzero(peaks)
    vals = smooth[ys, xs]
    order = np.argsort(-vals, kind="stable")
    out: list[tuple[int, int, float]] = []
    taken = np.empty((0, 2))
    for i in order:
        y, x = int(ys[i]), int(xs[i])
        if taken.size and np.min(np.hypot(taken[:, 0] - y, taken[:, 1] - x)) <= PEAK_RADIUS:
            continue  # a flat-topped (saturated) peak seen twice
        out.append((y, x, float(vals[i])))
        taken = np.vstack([taken, (y, x)])
        if len(out) >= MAX_STARS:
            break
    return out


def adaptive_moments(cut: np.ndarray, max_iter: int = 50) -> tuple[float, float, np.ndarray] | None:
    """(x, y, covariance) of a background-subtracted cutout, or None when it does not converge."""
    n = cut.shape[0]
    yy, xx = np.mgrid[0:n, 0:n].astype(np.float64)
    cx = cy = (n - 1) / 2.0
    cov = np.array([[4.0, 0.0], [0.0, 4.0]])
    data = np.where(np.isfinite(cut), cut, 0.0)
    for _ in range(max_iter):
        try:
            inv = np.linalg.inv(cov)
        except np.linalg.LinAlgError:
            return None
        dx, dy = xx - cx, yy - cy
        wgt = np.exp(-0.5 * (inv[0, 0] * dx * dx + 2 * inv[0, 1] * dx * dy + inv[1, 1] * dy * dy))
        f = data * wgt
        total = f.sum()
        if not total > 0:
            return None
        ncx, ncy = (f * xx).sum() / total, (f * yy).sum() / total
        dx, dy = xx - ncx, yy - ncy
        m = np.array([[(f * dx * dx).sum(), (f * dx * dy).sum()], [(f * dx * dy).sum(), (f * dy * dy).sum()]]) / total
        new = 2.0 * m
        if not (new[0, 0] > 0 and new[1, 1] > 0 and np.linalg.det(new) > 0):
            return None
        if new[0, 0] > (n / 2) ** 2 or new[1, 1] > (n / 2) ** 2:
            return None
        if not (0 <= ncx < n and 0 <= ncy < n):
            return None
        done = np.max(np.abs(new - cov)) < 1e-5 * np.trace(cov) and abs(ncx - cx) < 1e-4 and abs(ncy - cy) < 1e-4
        cov, cx, cy = new, ncx, ncy
        if done:
            return cx, cy, cov
    return None


def half_flux_radius(cut: np.ndarray, cx: float, cy: float, radius: float, flux: float) -> float:
    """The radius holding half of FLUX: each pixel's value spread evenly over HFR_SUBPIXELS² sub-pixels (a
    pixel-center profile is biased low for small stars), cumulated by radius and interpolated linearly."""
    n = HFR_SUBPIXELS
    offsets = (np.arange(n) + 0.5) / n - 0.5
    yy, xx = np.mgrid[0:cut.shape[0], 0:cut.shape[1]]
    near = np.hypot(xx - cx, yy - cy) <= radius + 1
    px, py, val = xx[near].astype(np.float64), yy[near].astype(np.float64), np.nan_to_num(cut[near]) / (n * n)
    sx = (px[:, None, None] + offsets[None, None, :] - cx)
    sy = (py[:, None, None] + offsets[None, :, None] - cy)
    r = np.hypot(sx, sy).ravel()
    v = np.broadcast_to(val[:, None, None], (val.size, n, n)).ravel()
    keep = r <= radius
    r, v = r[keep], v[keep]
    order = np.argsort(r, kind="stable")
    rs, cum = r[order], np.cumsum(v[order])
    half = cum[-1] / 2 if cum.size else flux / 2
    k = int(np.searchsorted(cum, half))
    if k == 0:
        return float(rs[0]) if rs.size else 0.0
    k = min(k, rs.size - 1)
    r0, r1, c0, c1 = rs[k - 1], rs[k], cum[k - 1], cum[k]
    return float(r0 + (r1 - r0) * ((half - c0) / (c1 - c0) if c1 != c0 else 0.0))


def measure_star(resid: np.ndarray, raw: np.ndarray, y: int, x: int, noise: float, saturation: float) -> Star | None:
    cut = resid[y - BOX:y + BOX + 1, x - BOX:x + BOX + 1].astype(np.float64)
    m = adaptive_moments(cut)
    if m is None:
        return None
    cx, cy, cov = m
    evals, evecs = np.linalg.eigh(cov)
    s_minor, s_major = math.sqrt(max(evals[0], 0.0)), math.sqrt(max(evals[1], 0.0))
    angle = math.degrees(math.atan2(evecs[1, 1], evecs[0, 1])) % 180.0
    if s_minor < MIN_STAR_SIGMA or s_major > BOX / 3:
        return None
    sigma = math.sqrt(s_major * s_minor)
    radius = min(float(BOX), max(3.0, 4.0 * sigma))
    yy, xx = np.mgrid[0:cut.shape[0], 0:cut.shape[1]]
    r = np.hypot(xx - cx, yy - cy).ravel()
    vals = np.nan_to_num(cut).ravel()
    inside = r <= radius
    flux = float(vals[inside].sum())
    if not flux > 0:
        return None
    hfr = half_flux_radius(cut, cx, cy, radius, flux)
    npix = int(inside.sum())
    snr = flux / math.sqrt(flux / GAIN + npix * noise**2)
    if snr < MIN_STAR_SNR:
        return None
    window = raw[y - 2:y + 3, x - 2:x + 3]
    peak = float(np.nanmax(window)) if np.isfinite(window).any() else float("nan")
    return Star(x=x - BOX + cx, y=y - BOX + cy, sigma_major=s_major, sigma_minor=s_minor, flux=flux, hfr=hfr,
                snr=snr, peak=peak, saturated=bool(peak >= SATURATED_PEAK * saturation), angle=angle)


def find_stars(pixels: np.ndarray, saturation: float, *, find_trails: bool = False) -> StarField:
    bkg, noise, tiles = background(pixels)
    resid = np.nan_to_num(pixels - bkg).astype(np.float64)
    cands = detect_candidates(resid, noise)
    stars = [s for y, x, _ in cands if (s := measure_star(resid, pixels, y, x, noise, saturation)) is not None]
    field = StarField(background_median=float(np.median(tiles)), noise=noise, stars=stars, candidates=len(cands))
    if find_trails:
        from . import trails

        field.trails = trails.count(resid, noise, stars, _median([s.fwhm for s in stars if not s.saturated]))
    return field


def elongation_angle(stars: list[Star]) -> float | None:
    """The stars' common major-axis direction (degrees, [0, 180)), or None (step 6 of the module notes)."""
    if len(stars) < ELONGATION_MIN_STARS or np.median([s.eccentricity for s in stars]) < ELONGATION_MIN_ECCENTRICITY:
        return None
    doubled = np.deg2rad([2.0 * s.angle for s in stars])
    c, sn = float(np.mean(np.cos(doubled))), float(np.mean(np.sin(doubled)))
    if math.hypot(c, sn) < ELONGATION_MIN_COHERENCE:
        return None
    return math.degrees(math.atan2(sn, c)) / 2.0 % 180.0


def _median(values: list[float]) -> float | None:
    v = [x for x in values if math.isfinite(x)]
    return float(np.median(v)) if v else None


def science_stats(pixels: np.ndarray, saturation: float) -> tuple[dict, StarField]:
    """The science section without the solve (added by the caller), and the stars for the solver's use."""
    field = find_stars(pixels, saturation, find_trails=True)
    good = [s for s in field.stars if not s.saturated]
    v = finite(pixels)
    return {
        "starCount": len(field.stars),
        "fwhmPx": _median([s.fwhm for s in good]),
        "fwhmArcsec": None,
        "hfrPx": _median([s.hfr for s in good]),
        "eccentricity": _median([s.eccentricity for s in good]),
        "backgroundMedian": field.background_median,
        "backgroundNoise": field.noise,
        "medianSnr": _median([s.snr for s in good]),
        "brightStarFlux": _median(sorted((s.flux for s in good), reverse=True)[:BRIGHT_STARS]),
        "elongationAngleDeg": elongation_angle(good),
        "trails": field.trails,
        "saturatedFraction": float(np.count_nonzero(v >= saturation) / v.size),
    }, field


def bias_stats(pixels: np.ndarray, *, master: bool = False) -> dict:
    """Noise (sigma-clipped σ), which for a single frame is the read noise; and the fixed pattern: the clipped
    spread of the row medians and of the column medians. A master's noise is the read noise ÷ √N, so it gives no
    read-noise estimate (design §3.2)."""
    _, std = clipped_stats(pixels)
    rows = np.nanmedian(pixels, axis=1)
    cols = np.nanmedian(pixels, axis=0)
    _, row_pattern = clipped_stats(rows) if rows.size > 1 else (0.0, 0.0)
    _, col_pattern = clipped_stats(cols) if cols.size > 1 else (0.0, 0.0)
    return {"readNoiseAdu": None if master else std, "noiseAdu": std,
            "rowPatternAdu": _finite_or_zero(row_pattern), "columnPatternAdu": _finite_or_zero(col_pattern)}


def _finite_or_zero(x: float) -> float:
    return float(x) if math.isfinite(x) else 0.0


def dark_stats(pixels: np.ndarray) -> dict:
    med, std = clipped_stats(pixels)
    threshold = med + HOT_PIXEL_SIGMA * std
    v = finite(pixels)
    hot = int(np.count_nonzero(v > threshold))
    return {"noiseAdu": std, "hotPixels": hot, "hotPixelFraction": hot / v.size, "hotThresholdAdu": threshold}


def flat_stats(pixels: np.ndarray, saturation: float) -> dict:
    h, w = pixels.shape
    b = max(1, int(min(h, w) * CORNER_FRACTION))
    corners = [pixels[:b, :b], pixels[:b, -b:], pixels[-b:, :b], pixels[-b:, -b:]]
    cy, cx = h // 2, w // 2
    center = pixels[max(0, cy - b // 2):cy - b // 2 + b, max(0, cx - b // 2):cx - b // 2 + b]
    center_med = float(np.nanmedian(center))
    corner_med = float(np.mean([np.nanmedian(c) for c in corners]))
    v = finite(pixels)
    return {
        "medianPercentOfSaturation": float(np.median(v)) / saturation * 100.0 if saturation > 0 else 0.0,
        "cornerToCenter": corner_med / center_med if center_med != 0 else 0.0,
        "clippedFraction": float(np.count_nonzero((v >= saturation) | (v <= 0)) / v.size),
    }
