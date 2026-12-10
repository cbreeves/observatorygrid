# SPDX-License-Identifier: Apache-2.0
"""Frame-type detection (docs/design/frame-analysis.md §3). Frames mode: the observer's category. Zip mode, in
order: folder and file names; then the measured statistics; IMAGETYP only as a hint when neither decides. The
method is recorded on the row.

Statistics (constants below):
- science: at least SCIENCE_MIN_STARS stars measured (stats.find_stars);
- flat: no star field, median at least FLAT_MIN_LEVEL of saturation, and smooth: the tile medians' second
  differences are small against the level (vignetting is a smooth curve; structure is not);
- bias or dark: no star field and median under DARK_MAX_LEVEL of saturation. Bias and dark can't be told apart
  reliably from one frame's pixels (a short dark looks like a bias); a hot-pixel share of at least
  DARK_MIN_HOT_FRACTION says dark, else a low noise says bias. If IMAGETYP names bias or dark it decides
  between the two, and the method is then "header-hint".
"""
from __future__ import annotations

import re

import numpy as np

from . import stats
from .hints import image_type_hint

SCIENCE_MIN_STARS = 10
FLAT_MIN_LEVEL = 0.10
DARK_MAX_LEVEL = 0.10
FLAT_MAX_ROUGHNESS = 0.05  # median |second difference| of neighboring tile medians ÷ the median level
DARK_MIN_HOT_FRACTION = 1e-4

# Name tokens (lower case; separators are anything but letters and digits, and camel-case boundaries).
_NAME_RULES: tuple[tuple[re.Pattern[str], str], ...] = (
    (re.compile(r"(^|[^a-z])(dark[ _\-.]?flats?|flat[ _\-.]?darks?|darkflats?|flatdarks?|dflats?)([^a-z]|$)"),
     "dark-flat"),
    (re.compile(r"(^|[^a-z])(bias(es)?|offsets?|zeros?)([^a-z]|$)"), "bias"),
    (re.compile(r"(^|[^a-z])(darks?)([^a-z]|$)"), "dark"),
    (re.compile(r"(^|[^a-z])(flats?|flatfields?|skyflats?|twilightflats?|panelflats?)([^a-z]|$)"), "flat"),
    (re.compile(r"(^|[^a-z])(lights?|science|sci|objects?)([^a-z]|$)"), "science"),
)


def _split_camel(s: str) -> str:
    return re.sub(r"(?<=[a-z])(?=[A-Z])", "_", s)


def type_from_name(path: str) -> str | None:
    """The type a path's names say: the file name first, then folders from the innermost out."""
    segments = [s for s in re.split(r"[\\/]", path) if s]
    for segment in reversed(segments):
        text = _split_camel(segment).lower()
        for pattern, kind in _NAME_RULES:
            if pattern.search(text):
                return kind
    return None


def type_from_statistics(pixels: np.ndarray, saturation: float, field: stats.StarField | None = None,
                         image_type: str | None = None) -> tuple[str | None, str]:
    """(type or None, method) from the pixels, with IMAGETYP to separate bias from dark."""
    if field is None:
        field = stats.find_stars(pixels, saturation)
    if len(field.stars) >= SCIENCE_MIN_STARS:
        return "science", "statistics"
    level = float(np.nanmedian(pixels)) / saturation if saturation > 0 else 0.0
    if level >= FLAT_MIN_LEVEL and _smooth(pixels):
        return "flat", "statistics"
    if level < DARK_MAX_LEVEL:
        hint = image_type_hint(image_type)
        if hint in ("bias", "dark", "dark-flat"):
            return hint, "header-hint"
        dark = stats.dark_stats(pixels)
        return ("dark" if dark["hotPixelFraction"] >= DARK_MIN_HOT_FRACTION else "bias"), "statistics"
    return None, "undetermined"


def _smooth(pixels: np.ndarray) -> bool:
    _, _, tiles = stats.background(pixels)
    level = float(np.median(tiles))
    if level <= 0:
        return False
    jumps = [np.abs(np.diff(tiles, n=2, axis=a)).ravel() for a in (0, 1) if tiles.shape[a] > 2]
    if not jumps:
        return True
    return float(np.median(np.concatenate(jumps))) / level <= FLAT_MAX_ROUGHNESS


def decide_type(*, category: str | None, path: str, pixels: np.ndarray, saturation: float,
                image_type: str | None, field: stats.StarField | None = None) -> tuple[str | None, str]:
    """(frame type, method) for a row. CATEGORY is the observer's (frames mode), or None in zip mode."""
    if category:
        return category, "category"
    by_name = type_from_name(path)
    if by_name:
        return by_name, "name"
    kind, method = type_from_statistics(pixels, saturation, field, image_type)
    if kind:
        return kind, method
    hint = image_type_hint(image_type)
    if hint:
        return hint, "header-hint"
    return None, "undetermined"
