# SPDX-License-Identifier: Apache-2.0
"""Colour data (docs/design/frame-analysis.md §3.1): one-shot-colour mosaics and RGB images.

- **Detection**, in order: the conversion (siril-cli's DSLR raw output is a CFA mosaic), the format's own header
  (SER ColorID, ADV IMAGE-BAYER-PATTERN, an RGB AVI), a BAYERPAT header hint (or three planes, NAXIS3 = 3), and for
  other mono frames a statistical test: the medians of the four 2×2 sub-lattices differ by at least
  CFA_MIN_CONTRAST of their mean level and by at least CFA_MIN_SIGMAS standard errors. A mono sensor's sub-lattices
  sample the same scene one pixel apart, so their medians agree to within a gradient's step; a colour sensor's
  channels differ by their filters' response to the sky, a flat panel or the dark current (the "flat-field-like"
  regions are the frame's background, which the medians select).
- **Measurement**: stars on a mosaic are measured on the 2×2 superpixel image (each block's mean: smooth across
  the colour channels), on an RGB image on its green plane. Star sizes are reported in sensor pixels: the
  superpixel σ is doubled and the 2×2 block's own spread (variance 0.25 px² per axis) removed; HFR is doubled
  and scaled by the same correction.
- **Calibration frames** (bias, dark, flat, dark-flat) get statistics per channel: R, G1, G2, B of a Bayer mosaic
  (the pattern's letters; P00…P11 when the pattern is unknown), or R, G, B planes.
"""
from __future__ import annotations

import math

import numpy as np

from . import stats
from .readers import Frame

CFA_MIN_CONTRAST = 0.02
CFA_MIN_SIGMAS = 10.0
CFA_MIN_SIZE = 16  # px per side
SUPERPIXEL_VARIANCE = 0.25  # px² per axis: a 2×2 mean's sample offsets of ±0.5 px


def sublattices(pixels: np.ndarray) -> list[np.ndarray]:
    """The four 2×2 sub-lattices, row by row: (0,0), (0,1), (1,0), (1,1)."""
    return [pixels[0::2, 0::2], pixels[0::2, 1::2], pixels[1::2, 0::2], pixels[1::2, 1::2]]


def lattice_noise(pixels: np.ndarray) -> float:
    """Pixel-to-pixel noise from second differences of samples two columns apart, p[x−2] − 2·p[x] + p[x+2] (the
    same colour channel on a mosaic; gradients such as vignetting cancel): 1.4826 × MAD ÷ √6."""
    if pixels.shape[1] < 5:
        return float("nan")
    p = pixels.astype(np.float64, copy=False)
    d = stats.sample(p[:, 4:] - 2.0 * p[:, 2:-2] + p[:, :-4])
    if d.size == 0:
        return float("nan")
    return float(np.median(np.abs(d - np.median(d)))) * stats.MAD_TO_SIGMA / math.sqrt(6.0)


def has_cfa_pattern(pixels: np.ndarray) -> bool:
    """The statistical 2×2 test (module docstring)."""
    if pixels.ndim != 2 or min(pixels.shape) < CFA_MIN_SIZE:
        return False
    subs = sublattices(pixels)
    medians = np.array([float(np.nanmedian(stats.sample(s))) for s in subs])
    level = float(np.mean(medians))
    noise = lattice_noise(pixels)
    n = min(stats.sample(s).size for s in subs)
    if not (math.isfinite(level) and math.isfinite(noise)) or level <= 0 or n == 0:
        return False
    spread = float(np.max(np.abs(medians - level)))
    standard_error = 1.2533 * noise / math.sqrt(n)  # of a median
    return spread >= CFA_MIN_CONTRAST * level and spread >= CFA_MIN_SIGMAS * max(standard_error, 1e-12)


def superpixel(pixels: np.ndarray) -> np.ndarray:
    """Each 2×2 block's mean (an odd last row or column is dropped)."""
    h, w = (pixels.shape[0] // 2) * 2, (pixels.shape[1] // 2) * 2
    p = pixels[:h, :w].astype(np.float32)
    return ((p[0::2, 0::2] + p[0::2, 1::2] + p[1::2, 0::2] + p[1::2, 1::2]) * np.float32(0.25)).astype(np.float32)


def measurement_image(frame: Frame) -> tuple[np.ndarray, int, str]:
    """(image for stars and type detection, binning factor, measuredOn)."""
    if frame.color == "rgb":
        return frame.pixels[1], 1, "green-plane"
    if frame.color == "cfa" and min(frame.pixels.shape) >= 2:
        return superpixel(frame.pixels), 2, "superpixel"
    return frame.pixels, 1, "image"


def to_sensor_fwhm(fwhm: float | None, binning: int) -> float | None:
    """A FWHM measured on the superpixel image, in sensor pixels (module docstring)."""
    if fwhm is None or binning == 1:
        return fwhm
    sigma = fwhm / stats.FWHM_PER_SIGMA * binning
    return stats.FWHM_PER_SIGMA * math.sqrt(max(sigma * sigma - SUPERPIXEL_VARIANCE, 0.0))


def channel_names(frame: Frame) -> list[str]:
    if frame.color == "rgb":
        return ["R", "G", "B"]
    pattern = frame.cfa_pattern
    if not pattern:
        return ["P00", "P01", "P10", "P11"]
    names, seen = [], {}
    for letter in pattern:
        seen[letter] = seen.get(letter, 0) + 1
        names.append(letter)
    counts = {k: v for k, v in seen.items() if v > 1}
    numbered: dict[str, int] = {}
    out = []
    for letter in names:
        if letter in counts:
            numbered[letter] = numbered.get(letter, 0) + 1
            out.append(f"{letter}{numbered[letter]}")
        else:
            out.append(letter)
    return out


def channel_stats(frame: Frame) -> list[dict] | None:
    """Per-channel median, clipped noise and level relative to green (the schema's ChannelStats), or None."""
    if frame.color == "rgb":
        planes = [frame.pixels[i] for i in range(3)]
    elif frame.color == "cfa":
        planes = sublattices(frame.pixels)
    else:
        return None
    names = channel_names(frame)
    rows = []
    for name, plane in zip(names, planes):
        median, noise = stats.clipped_stats(plane)
        rows.append({"channel": name, "median": median, "noiseAdu": noise, "relativeToGreen": None})
    greens = [r["median"] for r in rows if r["channel"].startswith("G")]
    green = float(np.mean(greens)) if greens else 0.0
    if green > 0 and math.isfinite(green):
        for r in rows:
            r["relativeToGreen"] = r["median"] / green
    if not all(math.isfinite(r["median"]) and math.isfinite(r["noiseAdu"]) for r in rows):
        return None
    return rows


def detect(frame: Frame) -> Frame:
    """FRAME, marked as a mosaic when a mono frame passes the statistical test."""
    if frame.color == "mono" and frame.color_method == "none" and has_cfa_pattern(frame.pixels):
        frame.color, frame.color_method = "cfa", "statistics"
    return frame


def info(frame: Frame, measured_on: str) -> dict:
    """The row's `color` object."""
    pattern = frame.cfa_pattern if frame.color == "cfa" else None
    return {"layout": frame.color, "pattern": pattern, "method": frame.color_method, "measuredOn": measured_on}
