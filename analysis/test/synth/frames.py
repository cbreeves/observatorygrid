# SPDX-License-Identifier: Apache-2.0
"""Synthetic frames of every type with known properties (T-080): star fields with a known FWHM, ellipticity
and noise; bias with a known offset and read noise; darks with a known dark current and planted hot pixels;
flats with known vignetting and level. Everything is generated from a seed; no real observations (rule 7)."""
from __future__ import annotations

import math
from pathlib import Path
from typing import Any

import numpy as np
from astropy.io import fits

FWHM_PER_SIGMA = 2.0 * math.sqrt(2.0 * math.log(2.0))


def stars(h: int = 512, w: int = 768, *, n: int = 60, fwhm: float = 3.5, ellipticity: float = 0.0, angle: float = 0.0,
          background: float = 800.0, noise: float = 10.0, peak: tuple[float, float] = (2000.0, 20000.0),
          saturate: int = 0, hot: int = 0, seed: int = 1, margin: int = 24) -> tuple[np.ndarray, np.ndarray]:
    """(uint16 frame, (n, 2) star positions x, y). ELLIPTICITY = 1 − b/a; ANGLE of the major axis in degrees.
    SATURATE stars get a peak far over 65535 (clipped flat tops); HOT single pixels are planted."""
    rng = np.random.default_rng(seed)
    image = np.full((h, w), background, dtype=np.float64)
    xs = rng.uniform(margin, w - margin, n)
    ys = rng.uniform(margin, h - margin, n)
    peaks = rng.uniform(*peak, n)
    peaks[:saturate] = 300000.0
    sa = fwhm / FWHM_PER_SIGMA / math.sqrt(1 - ellipticity)  # geometric mean of the axes = fwhm
    sb = fwhm / FWHM_PER_SIGMA * math.sqrt(1 - ellipticity)
    t = math.radians(angle)
    c, s = math.cos(t), math.sin(t)
    half = int(math.ceil(6 * sa))
    for x0, y0, p in zip(xs, ys, peaks):
        xa, xb = max(0, int(x0) - half), min(w, int(x0) + half + 1)
        ya, yb = max(0, int(y0) - half), min(h, int(y0) + half + 1)
        yy, xx = np.mgrid[ya:yb, xa:xb]
        u = (xx - x0) * c + (yy - y0) * s
        v = -(xx - x0) * s + (yy - y0) * c
        image[ya:yb, xa:xb] += p * np.exp(-0.5 * ((u / sa) ** 2 + (v / sb) ** 2))
    image += rng.normal(0, noise, image.shape)
    if hot:
        hy, hx = rng.integers(margin, h - margin, hot), rng.integers(margin, w - margin, hot)
        image[hy, hx] = 30000.0
    return np.clip(np.rint(image), 0, 65535).astype(np.uint16), np.column_stack([xs, ys])


def bias(h: int = 400, w: int = 600, *, offset: float = 500.0, read_noise: float = 6.0, seed: int = 2) -> np.ndarray:
    rng = np.random.default_rng(seed)
    return np.clip(np.rint(rng.normal(offset, read_noise, (h, w))), 0, 65535).astype(np.uint16)


def dark(h: int = 400, w: int = 600, *, offset: float = 500.0, read_noise: float = 6.0, current: float = 40.0,
         hot: int = 37, seed: int = 3) -> tuple[np.ndarray, int]:
    """(frame, hot pixels planted): CURRENT ADU of dark signal above the offset."""
    rng = np.random.default_rng(seed)
    image = rng.normal(offset + current, read_noise, (h, w))
    idx = rng.choice(h * w, hot, replace=False)
    image.ravel()[idx] = offset + current + rng.uniform(200, 5000, hot)
    return np.clip(np.rint(image), 0, 65535).astype(np.uint16), hot


def flat(h: int = 400, w: int = 600, *, level: float = 30000.0, corner_ratio: float = 0.7, noise: float = 50.0,
         seed: int = 4) -> np.ndarray:
    """A flat whose corners are CORNER_RATIO of its center: a radial falloff 1 − k·r², r = 1 in the corners."""
    rng = np.random.default_rng(seed)
    yy, xx = np.mgrid[0:h, 0:w]
    r2 = ((xx - (w - 1) / 2) ** 2 + (yy - (h - 1) / 2) ** 2) / (((w - 1) / 2) ** 2 + ((h - 1) / 2) ** 2)
    image = level * (1 - (1 - corner_ratio) * r2) + rng.normal(0, noise, (h, w))
    return np.clip(np.rint(image), 0, 65535).astype(np.uint16)


def write_fits(path: Path, data: np.ndarray, header: dict[str, Any] | None = None, *, compressed: bool = False) -> Path:
    """DATA as a FITS file (uint16 stored as int16 + BZERO, as cameras do), with header keywords."""
    hdr = fits.Header()
    for k, v in (header or {}).items():
        hdr[k] = v
    if compressed:
        fits.HDUList([fits.PrimaryHDU(), fits.CompImageHDU(data, header=hdr, compression_type="RICE_1")]).writeto(
            path, overwrite=True)
    else:
        fits.PrimaryHDU(data, header=hdr).writeto(path, overwrite=True)
    return path
