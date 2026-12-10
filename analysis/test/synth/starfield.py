# SPDX-License-Identifier: Apache-2.0
"""Synthetic star fields (T-079): stars from a catalogue extract (ra, dec, G) projected through a
known TAN WCS and rendered as Gaussian profiles on a noisy background, as a 16-bit FITS frame with
no WCS in its header (the solver must find the solution from the pixels and the hints alone).
"""
from __future__ import annotations

import csv
import math
from dataclasses import dataclass
from pathlib import Path

import numpy as np
from astropy.io import fits
from astropy.wcs import WCS

FIXTURES = Path(__file__).resolve().parent.parent / "fixtures"
GAIA_M67 = FIXTURES / "gaia_dr3_m67.csv"


@dataclass(frozen=True)
class Field:
    """The true geometry of a synthetic frame."""
    ra: float  # degrees, at the image center
    dec: float
    scale: float  # arcsec per pixel
    rotation: float  # degrees, position angle of the image's +y axis east of north
    width: int
    height: int

    def wcs(self) -> WCS:
        w = WCS(naxis=2)
        w.wcs.ctype = ["RA---TAN", "DEC--TAN"]
        w.wcs.crval = [self.ra, self.dec]
        w.wcs.crpix = [(self.width + 1) / 2, (self.height + 1) / 2]  # FITS 1-based center
        s = self.scale / 3600.0
        t = math.radians(self.rotation)
        # North up, east left at rotation 0 (the sky as seen), turned by ROTATION.
        w.wcs.cd = [[-s * math.cos(t), s * math.sin(t)], [s * math.sin(t), s * math.cos(t)]]
        return w

    @property
    def height_deg(self) -> float:
        return self.height * self.scale / 3600.0


def load_catalogue(path: Path = GAIA_M67) -> np.ndarray:
    """(n, 3) array of ra, dec, G from a CSV with those columns."""
    with open(path, newline="") as f:
        rows = [(float(r["ra"]), float(r["dec"]), float(r["g"])) for r in csv.DictReader(f)]
    return np.array(rows, dtype=float)


def render(field: Field, stars: np.ndarray, fwhm: float = 3.2, background: float = 1000.0,
           noise: float = 12.0, seed: int = 79) -> np.ndarray:
    """A (height, width) uint16 frame, row 0 = FITS row 1 (the bottom)."""
    rng = np.random.default_rng(seed)
    image = np.full((field.height, field.width), background, dtype=np.float64)
    x, y = field.wcs().all_world2pix(stars[:, 0], stars[:, 1], 0)
    sigma = fwhm / 2.3548
    half = int(math.ceil(5 * sigma))
    for xi, yi, g in zip(x, y, stars[:, 2]):
        if not (-half <= xi < field.width + half and -half <= yi < field.height + half):
            continue
        peak = min(55000.0, 40000.0 * 10 ** (-0.4 * (g - 9.0)))
        x0, x1 = max(0, int(xi) - half), min(field.width, int(xi) + half + 1)
        y0, y1 = max(0, int(yi) - half), min(field.height, int(yi) + half + 1)
        if x0 >= x1 or y0 >= y1:
            continue
        yy, xx = np.mgrid[y0:y1, x0:x1]
        image[y0:y1, x0:x1] += peak * np.exp(-((xx - xi) ** 2 + (yy - yi) ** 2) / (2 * sigma**2))
    image += rng.normal(0.0, noise, image.shape)
    return np.clip(np.rint(image), 0, 65535).astype(np.uint16)


def in_frame(field: Field, stars: np.ndarray) -> int:
    x, y = field.wcs().all_world2pix(stars[:, 0], stars[:, 1], 0)
    return int(np.count_nonzero((x >= 0) & (x < field.width) & (y >= 0) & (y < field.height)))


def write_fits(path: Path, image: np.ndarray) -> None:
    """A bare 16-bit FITS frame: no WCS, no pointing keywords."""
    hdu = fits.PrimaryHDU(image)
    hdu.header["EXPTIME"] = 60.0
    hdu.writeto(path, overwrite=True)
