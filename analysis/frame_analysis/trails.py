# SPDX-License-Identifier: Apache-2.0
"""Satellite and aircraft trails (docs/design/frame-analysis.md §3.3, T-099): linear features found by a Hough
transform on the background-subtracted, star-masked image. numpy only.

1. The background-subtracted image (stats.find_stars' residual) is block-averaged so its longer side is at most
   MAX_SIDE pixels (a trail a few pixels wide keeps most of its signal while the noise falls by the block size).
2. Stars are masked: a disc around each measured star out to where its profile falls under the threshold (twice that
   for saturated stars), estimated from its measured flux and width.
3. Pixels above SIGMA × the (block-averaged) noise vote in a Hough accumulator: 1° steps of the line's normal angle,
   1-pixel steps of its distance from the origin. If more than MAX_HIT_FRACTION of the pixels are above the threshold
   (a large nebula, a residual gradient), the frame is not checked (0 trails).
4. The strongest accumulator cells are verified, at most MAX_CANDIDATES of them, by walking the line pixel by
   pixel (a point is lit when a pixel within 1 px across the line is above the threshold): the longest stretch of
   lit or star-masked points, with gaps of at most MAX_GAP dark points, must be at least MIN_LENGTH_FRACTION of the
   image's shorter side long (and at least MIN_LENGTH_PX), at least MAX_MASKED_SHARE of it outside star masks, with
   at least MIN_FILL of its unmasked points lit and at least MIN_FILL × the minimum length lit in all (a star's mask
   on the line neither breaks the stretch nor counts as lit, so crowded fields keep their trails); and
   the line must be narrow: at least MIN_NARROW of its lit points have both neighbours at twice the stars' FWHM
   plus 2 px (across the line) below the threshold, which rejects nebulae and other extended light. A verified
   trail's pixels stop voting. Cells with fewer than MIN_FILL² × the minimum length of votes aren't tried.
5. Lines within AXIS_TOLERANCE_DEG of the rows or columns are ignored: they are the sensor's column and row defects
   (uncalibrated lights), not trails. (A defect column also votes, more weakly, in the 1° cells next to its own.)
"""
from __future__ import annotations

import math
from collections.abc import Sequence
from typing import Protocol

import numpy as np

MAX_SIDE = 1024
SIGMA = 3.0
MAX_HIT_FRACTION = 0.10
MAX_CANDIDATES = 20
MIN_LENGTH_FRACTION = 0.2
MIN_LENGTH_PX = 20
MAX_GAP = 3
MIN_FILL = 0.5
MIN_NARROW = 0.6
MAX_MASKED_SHARE = 0.5  # at least this share of a stretch must be outside star masks
DEFAULT_FWHM = 3.0  # px, when the frame has no measured stars
ANGLES = np.deg2rad(np.arange(180.0))
AXIS_TOLERANCE_DEG = 2
AXIS_ALIGNED = tuple(a % 180 for c in (0, 90) for a in range(c - AXIS_TOLERANCE_DEG, c + AXIS_TOLERANCE_DEG + 1))


class StarLike(Protocol):
    x: float
    y: float
    sigma_major: float
    sigma_minor: float
    flux: float
    saturated: bool


def _bin(a: np.ndarray, b: int) -> np.ndarray:
    if b == 1:
        return a.astype(np.float64)
    h, w = (a.shape[0] // b) * b, (a.shape[1] // b) * b
    return a[:h, :w].astype(np.float64).reshape(h // b, b, w // b, b).mean(axis=(1, 3))


def _star_mask(shape: tuple[int, int], stars: Sequence[StarLike], b: int, threshold: float) -> np.ndarray:
    """True where a star's light is above THRESHOLD (in unbinned ADU per pixel), in binned coordinates."""
    mask = np.zeros(shape, dtype=bool)
    h, w = shape
    for s in stars:
        peak = s.flux / (2 * math.pi * s.sigma_major * s.sigma_minor) if s.sigma_major > 0 and s.sigma_minor > 0 else 0
        reach = s.sigma_major * math.sqrt(2 * math.log(peak / threshold)) if peak > threshold else s.sigma_major
        r = (reach * (2.0 if s.saturated else 1.0) + 2.0) / b + 1.0
        cx, cy = (s.x - (b - 1) / 2) / b, (s.y - (b - 1) / 2) / b  # binned pixel j's center is unbinned j·b + (b−1)/2
        x0, x1 = max(0, int(cx - r) - 1), min(w, int(cx + r) + 2)
        y0, y1 = max(0, int(cy - r) - 1), min(h, int(cy + r) + 2)
        if x0 >= x1 or y0 >= y1:
            continue
        yy, xx = np.mgrid[y0:y1, x0:x1]
        mask[y0:y1, x0:x1] |= (xx - cx) ** 2 + (yy - cy) ** 2 <= r * r
    return mask


def _rho(xs: np.ndarray, ys: np.ndarray, angle: float) -> np.ndarray:
    return xs * math.cos(angle) + ys * math.sin(angle)


def _accumulate(xs: np.ndarray, ys: np.ndarray, offset: int, size: int) -> np.ndarray:
    acc = np.zeros((len(ANGLES), size), dtype=np.int64)
    for i, angle in enumerate(ANGLES):
        idx = np.rint(_rho(xs, ys, angle)).astype(np.int64) + offset
        acc[i] = np.bincount(idx, minlength=size)[:size]
    return acc


def _sample_line(angle: float, rho: float, shape: tuple[int, int]) -> tuple[np.ndarray, np.ndarray]:
    """Integer pixel positions (x, y) every pixel along the line, inside the image."""
    h, w = shape
    nx, ny = math.cos(angle), math.sin(angle)
    reach = math.hypot(h, w)
    t = np.arange(-math.ceil(reach), math.ceil(reach) + 1, dtype=np.float64)
    x = np.rint(rho * nx - t * ny).astype(np.int64)
    y = np.rint(rho * ny + t * nx).astype(np.int64)
    inside = (x >= 0) & (x < w) & (y >= 0) & (y < h)
    return x[inside], y[inside]


def _lit(above: np.ndarray, x: np.ndarray, y: np.ndarray, angle: float, offsets: Sequence[float]) -> np.ndarray:
    """For each point, whether ABOVE is set at any of the OFFSETS across the line (pixels outside count as dark)."""
    h, w = above.shape
    nx, ny = math.cos(angle), math.sin(angle)
    out = np.zeros(x.size, dtype=bool)
    for o in offsets:
        qx, qy = np.rint(x + o * nx).astype(np.int64), np.rint(y + o * ny).astype(np.int64)
        inside = (qx >= 0) & (qx < w) & (qy >= 0) & (qy < h)
        out[inside] |= above[qy[inside], qx[inside]]
    return out


def _best_run(lit: np.ndarray, masked: np.ndarray) -> tuple[int, int, int]:
    """(start, end, lit count) of the longest stretch of LIT or MASKED points with gaps of dark points of at most
    MAX_GAP: a star's mask on the line neither breaks a run nor counts as lit."""
    usable = lit | masked
    idx = np.nonzero(usable)[0]
    if idx.size == 0:
        return 0, 0, 0
    breaks = np.nonzero(np.diff(idx) > MAX_GAP + 1)[0]
    starts = idx[np.concatenate([[0], breaks + 1])]
    ends = idx[np.concatenate([breaks, [idx.size - 1]])]
    k = int(np.argmax(ends - starts))
    return int(starts[k]), int(ends[k]), int(np.count_nonzero(lit[starts[k]:ends[k] + 1]))


def count(resid: np.ndarray, noise: float, stars: Sequence[StarLike], fwhm_px: float | None) -> int:
    """Trails in RESID (the background-subtracted frame, (h, w)) with NOISE its per-pixel noise (ADU)."""
    if not noise > 0 or resid.ndim != 2 or min(resid.shape) < 16:
        return 0
    b = max(1, math.ceil(max(resid.shape) / MAX_SIDE))
    img = np.nan_to_num(_bin(resid, b))
    threshold = SIGMA * noise / b
    mask = _star_mask(img.shape, stars, b, SIGMA * noise)
    above = (img > threshold) & ~mask
    ys, xs = np.nonzero(above)
    if xs.size == 0 or xs.size > MAX_HIT_FRACTION * above.size:
        return 0
    xs, ys = xs.astype(np.float64), ys.astype(np.float64)
    h, w = img.shape
    diag = int(math.ceil(math.hypot(h, w)))
    offset, size = diag + 1, 2 * diag + 3
    acc = _accumulate(xs, ys, offset, size)
    acc[list(AXIS_ALIGNED)] = 0
    min_length = max(MIN_LENGTH_PX, MIN_LENGTH_FRACTION * min(h, w))
    half_width = max(3, math.ceil(2.0 * (fwhm_px or DEFAULT_FWHM) / b) + 2)
    active = np.ones(xs.size, dtype=bool)
    found = 0
    for _ in range(MAX_CANDIDATES):
        ti, ri = np.unravel_index(int(np.argmax(acc)), acc.shape)
        if acc[ti, ri] < MIN_FILL * min_length * MIN_FILL:
            break
        angle, rho = float(ANGLES[ti]), float(ri - offset)
        x, y = _sample_line(angle, rho, (h, w))
        lit = _lit(above, x, y, angle, (-1, 0, 1))
        masked = mask[y, x] & ~lit
        start, end, n_lit = _best_run(lit, masked)
        length = end - start + 1 if n_lit else 0
        usable = length - int(np.count_nonzero(masked[start:end + 1])) if n_lit else 0
        ok = (length >= min_length and n_lit >= MIN_FILL * max(usable, 1) and n_lit >= MIN_FILL * min_length
              and usable >= MAX_MASKED_SHARE * length)
        if ok:
            on = np.nonzero(lit[start:end + 1])[0] + start
            beside = (_lit(above, x[on], y[on], angle, (half_width,))
                      | _lit(above, x[on], y[on], angle, (-half_width,)))
            ok = float(np.mean(~beside)) >= MIN_NARROW
        if ok:
            found += 1
            gone = active & (np.abs(_rho(xs, ys, angle) - rho) <= half_width)
            acc -= _accumulate(xs[gone], ys[gone], offset, size)
            acc[list(AXIS_ALIGNED)] = 0
            active &= ~gone
        else:
            acc[max(0, ti - 2):ti + 3, max(0, ri - 3):ri + 4] = 0
    return found
