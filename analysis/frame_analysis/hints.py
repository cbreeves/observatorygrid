# SPDX-License-Identifier: Apache-2.0
"""Header hints (docs/design/frame-analysis.md decision 1): DATE-OBS, EXPTIME, FILTER, IMAGETYP, a header WCS, the
sensor temperature (CCD-TEMP, else SET-TEMP) and the binning (XBINNING, YBINNING) are read only to be shown beside the measurements, to guide the solver and to flag disagreements. Nothing here
is ever written into a measured field. Values are cleaned (printable, bounded) because headers are untrusted.
Site keywords (SITELAT, SITELONG, OBSGEO-*) are never read (request-responses.md §6)."""
from __future__ import annotations

import math
import re
import warnings
from collections.abc import Mapping
from typing import Any

MAX_HINT_CHARS = 40
_PRINTABLE = re.compile(r"[^\x20-\x7e]")


def _text(v: Any) -> str | None:
    if v is None or isinstance(v, bool):
        return None
    s = _PRINTABLE.sub("", str(v)).strip()
    return s[:MAX_HINT_CHARS] or None


def _number(v: Any) -> float | None:
    if isinstance(v, bool):
        return None
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return f if math.isfinite(f) and f >= 0 else None


def _temperature(header: Mapping[str, Any]) -> float | None:
    for key in ("CCD-TEMP", "SET-TEMP"):
        v = header.get(key)
        if v is None or isinstance(v, bool):
            continue
        try:
            t = float(v)
        except (TypeError, ValueError):
            continue
        if math.isfinite(t) and -100.0 <= t <= 100.0:
            return t
    return None


def _binning(header: Mapping[str, Any]) -> str | None:
    def factor(key: str) -> int | None:
        v = header.get(key)
        if v is None or isinstance(v, bool):
            return None
        try:
            f = float(v)
        except (TypeError, ValueError):
            return None
        return int(f) if math.isfinite(f) and f == int(f) and 1 <= f <= 16 else None

    x = factor("XBINNING")
    y = factor("YBINNING") if "YBINNING" in header else x
    return f"{x}x{y}" if x and y else None


def has_celestial_wcs(header: Mapping[str, Any]) -> bool:
    c1, c2 = str(header.get("CTYPE1", "")).upper(), str(header.get("CTYPE2", "")).upper()
    return c1.startswith("RA--") and c2.startswith("DEC-") and "CRVAL1" in header and "CRVAL2" in header


def header_hints(header: Mapping[str, Any]) -> dict[str, Any]:
    """The schema's HeaderHints object."""
    exposure = _number(header.get("EXPTIME")) if "EXPTIME" in header else _number(header.get("EXPOSURE"))
    return {
        "dateObs": _text(header.get("DATE-OBS")),
        "exposureSeconds": exposure,
        "filter": _text(header.get("FILTER")),
        "imageType": _text(header.get("IMAGETYP")),
        "wcs": has_celestial_wcs(header),
        "sensorTemperatureC": _temperature(header),
        "binning": _binning(header),
    }


def header_wcs_center(header: Mapping[str, Any], width: int, height: int) -> tuple[float, float] | None:
    """The field center (RA, Dec in degrees) of a header WCS, or None when there is none or it is unusable."""
    if not has_celestial_wcs(header):
        return None
    from astropy.io import fits
    from astropy.wcs import WCS

    keys = ("CTYPE1", "CTYPE2", "CRVAL1", "CRVAL2", "CRPIX1", "CRPIX2", "CDELT1", "CDELT2", "CROTA2",
            "CD1_1", "CD1_2", "CD2_1", "CD2_2", "PC1_1", "PC1_2", "PC2_1", "PC2_2", "CUNIT1", "CUNIT2", "EQUINOX")
    h = fits.Header()
    h["NAXIS"], h["NAXIS1"], h["NAXIS2"] = 2, width, height
    for k in keys:
        if k in header and not isinstance(header[k], bool):
            h[k] = header[k]
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            w = WCS(h, naxis=2)
            ra, dec = (float(v) for v in w.all_pix2world([[(width + 1) / 2, (height + 1) / 2]], 1)[0])
    except Exception:  # noqa: BLE001 — any malformed WCS is just "no hint"
        return None
    if not (math.isfinite(ra) and math.isfinite(dec) and -90 <= dec <= 90):
        return None
    return ra % 360.0, dec


# IMAGETYP values as written by common capture programs, to the schema's frame types.
_IMAGETYP = (
    (re.compile(r"dark\s*-?\s*flat|flat\s*-?\s*dark"), "dark-flat"),
    (re.compile(r"bias|offset|zero"), "bias"),
    (re.compile(r"dark"), "dark"),
    (re.compile(r"flat"), "flat"),
    (re.compile(r"light|object|science"), "science"),
)


def image_type_hint(value: str | None) -> str | None:
    """IMAGETYP → a frame type, or None."""
    if not value:
        return None
    v = value.lower()
    for pattern, kind in _IMAGETYP:
        if pattern.search(v):
            return kind
    return None
