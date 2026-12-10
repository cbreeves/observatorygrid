# SPDX-License-Identifier: Apache-2.0
"""Master calibration frames and stacked lights (docs/design/frame-analysis.md §3.2).

A frame is a **master** (bias, dark, flat, dark-flat) or **stacked** (science) when, in order:
1. `category`: the observer marked the group "master" in the uploader (calibration categories only);
2. `header-hint`: IMAGETYP contains "master", or NCOMBINE / STACKCNT says more than one frame was combined;
3. `statistics`:
   - non-integer values in integer-ADU data: float samples above 1 (ADU, not normalized) of which more than
     NON_INTEGER_SHARE are not whole numbers, or normalized samples (≤ 1) that fit none of the usual integer
     scales (2^n − 1 or 2^n for 8–16 bits) over which the data spans at least MIN_LEVELS levels: a camera writes
     whole ADU, an average of frames does not;
   - noise far below a single frame's for the measured level: in a bright frame (median ≥ BRIGHT_LEVEL of
     saturation; flats and bright-sky lights) whose saturation is at least 4095 ADU, the pixel-to-pixel noise
     (color.lattice_noise) is below √(median × SIGNAL_SHARE ÷ MAX_GAIN): the shot noise of a single exposure
     even at the highest plausible gain of MAX_GAIN e⁻/ADU with at most half the median being offset.
   A calibrated single frame stored as float also passes the first test: such files are flagged "stacked" by
   statistics, and the method says so.

Masters get calibration statistics without single-frame expectations: a master bias has no read-noise estimate
(its noise is the read noise ÷ √N) but its residual row and column pattern; stacked lights get star statistics and
a solve, and are left out of the time-series checks (T-099).
"""
from __future__ import annotations

import math
from collections.abc import Mapping
from typing import Any

import numpy as np

from . import stats
from .color import lattice_noise

CALIBRATION = ("bias", "dark", "flat", "dark-flat")
NON_INTEGER_SHARE = 0.5
INTEGER_TOLERANCE = 0.01  # ADU: float32 keeps whole numbers below 2^24 exactly; scaled ones to about 1e-3
NORMALIZED_SCALES = tuple(sorted({(1 << b) - 1 for b in range(8, 17)} | {1 << b for b in range(8, 17)}))
MIN_LEVELS = 20  # a normalized scale is tested only when the data spans at least this many of its levels
BRIGHT_LEVEL = 0.10
MIN_SATURATION_FOR_NOISE_TEST = 4095.0
SIGNAL_SHARE = 0.5
MAX_GAIN = 16.0  # e⁻/ADU


def kind_for(frame_type: str | None) -> str | None:
    if frame_type in CALIBRATION:
        return "master"
    if frame_type == "science":
        return "stacked"
    return None


def frames_from_header(header: Mapping[str, Any]) -> int | None:
    for key in ("NCOMBINE", "STACKCNT"):
        v = header.get(key)
        if isinstance(v, bool):
            continue
        if isinstance(v, (int, float)) and math.isfinite(v) and v >= 1:
            return int(v)
    return None


def header_says_stacked(header: Mapping[str, Any]) -> bool:
    imagetyp = header.get("IMAGETYP")
    if isinstance(imagetyp, str) and "master" in imagetyp.lower():
        return True
    n = frames_from_header(header)
    return n is not None and n > 1


def non_integer(pixels: np.ndarray, sample_type: str) -> bool:
    if not sample_type.startswith("float"):
        return False
    v = stats.sample(pixels)
    if v.size == 0:
        return False
    if float(np.max(np.abs(v))) > 1.0:
        off = np.abs(v - np.rint(v)) > INTEGER_TOLERANCE
        return float(np.mean(off)) > NON_INTEGER_SHARE
    v = v[v != 0]
    if v.size == 0:
        return False
    span = float(np.percentile(v, 99.9) - np.percentile(v, 0.1))
    for scale in NORMALIZED_SCALES:
        if span * scale < MIN_LEVELS:
            continue  # the data spans too few of this scale's levels to tell anything
        x = v * scale
        if float(np.mean(np.abs(x - np.rint(x)) > INTEGER_TOLERANCE * 10)) <= NON_INTEGER_SHARE:
            return False  # quantized at this scale: one frame's whole ADU, normalized
    return True


def noise_below_single_frame(pixels: np.ndarray, saturation: float) -> bool:
    if saturation < MIN_SATURATION_FOR_NOISE_TEST:
        return False
    median = float(np.nanmedian(stats.sample(pixels)))
    if not median >= BRIGHT_LEVEL * saturation:
        return False
    noise = lattice_noise(pixels)
    floor = math.sqrt(median * SIGNAL_SHARE / MAX_GAIN)
    return math.isfinite(noise) and noise < floor


def detect(*, frame_type: str | None, master_flag: bool, header: Mapping[str, Any], pixels: np.ndarray,
           sample_type: str, saturation: float) -> dict | None:
    """The row's `stack` object, or None for a single frame. PIXELS: a 2-D image (a mosaic or one plane)."""
    kind = kind_for(frame_type)
    if kind is None:
        return None
    n = frames_from_header(header)
    if master_flag and kind == "master":
        return {"kind": kind, "method": "category", "framesFromHeader": n}
    if header_says_stacked(header):
        return {"kind": kind, "method": "header-hint", "framesFromHeader": n}
    if non_integer(pixels, sample_type) or noise_below_single_frame(pixels, saturation):
        return {"kind": kind, "method": "statistics", "framesFromHeader": n}
    return None
