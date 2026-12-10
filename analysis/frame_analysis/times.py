# SPDX-License-Identifier: Apache-2.0
"""Photometry times (docs/design/photometry.md §2 decision 4): every time is derived from the file and labelled with
where it came from. A single frame's mid-exposure is DATE-OBS + EXPTIME/2 (DATE-OBS taken as the start of the
exposure, the FITS convention); a video frame's time is its own timestamp (SER trailer or ADV UTC), as recorded.

Mid-exposure UTC → BJD_TDB (barycentric Julian date in the TDB scale) and airmass with astropy, using the target's
J2000 position and the site **rounded to 1°** (the response's `siteRegion`, never the exact location): the
barycentric correction then errs by under 0.4 ms (Earth's radius × 1° of arc ÷ c ≈ 0.37 ms), and the airmass by well
under 1 % above 20° altitude. Elevation is taken as 0 m (it moves BJD by nanoseconds).

The analysis network has no internet (frame-analysis.md §6): IERS tables come from the pinned astropy-iers-data
package (no downloads), the solar-system ephemeris is astropy's built-in one (ERFA's epv00, about 50 m in Earth's
position: far below 1 ms), and dates beyond the bundled tables degrade with a warning instead of failing.
"""
from __future__ import annotations

import math
import warnings
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any

#: Labels of where a time came from (the rows' `timeSource`).
TIME_SOURCES = ("date-obs-mid-exposure", "date-obs-no-exposure", "ser-trailer", "adv-utc")
#: Airmass is reported only above this altitude (secant airmass grows without bound near the horizon).
MIN_ALTITUDE_DEG = 3.0
UNIX_EPOCH_JD = 2440587.5

_configured = False


def _configure() -> None:
    global _configured
    if _configured:
        return
    from astropy.utils import iers

    iers.conf.auto_download = False
    iers.conf.iers_degraded_accuracy = "warn"
    _configured = True


def parse_utc(value: Any) -> datetime | None:
    """A DATE-OBS header hint (ISO 8601, assumed UTC when it has no zone) as an aware datetime; None if unusable."""
    if not isinstance(value, str) or not value.strip():
        return None
    text = value.strip().replace(" ", "T")
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    try:
        t = datetime.fromisoformat(text)
    except ValueError:
        return None
    if t.tzinfo is None:
        t = t.replace(tzinfo=timezone.utc)
    return t.astimezone(timezone.utc)


@dataclass(frozen=True)
class FrameTime:
    """A frame's time: mid-exposure UTC (aware), the exposure used (s, None when unknown), and the label."""
    utc: datetime
    exposure_s: float | None
    source: str


def frame_time(date_obs: Any, exposure_s: Any) -> FrameTime | None:
    """Mid-exposure from DATE-OBS + EXPTIME/2; without an exposure, DATE-OBS itself, labelled so."""
    start = parse_utc(date_obs)
    if start is None:
        return None
    if isinstance(exposure_s, (int, float)) and math.isfinite(exposure_s) and exposure_s >= 0:
        return FrameTime(start + timedelta(seconds=float(exposure_s) / 2.0), float(exposure_s), "date-obs-mid-exposure")
    return FrameTime(start, None, "date-obs-no-exposure")


def video_time(unix_seconds: float, source: str) -> FrameTime | None:
    if not math.isfinite(unix_seconds) or unix_seconds <= 0:
        return None
    return FrameTime(datetime.fromtimestamp(unix_seconds, tz=timezone.utc), None, source)


def iso(t: datetime) -> str:
    return t.astimezone(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def jd_utc(t: datetime) -> float:
    """The Julian date of UTC instant T (the AAVSO export's DATE; no leap-second smearing within the day)."""
    return UNIX_EPOCH_JD + t.timestamp() / 86400.0


@dataclass(frozen=True)
class Site:
    """The site rounded to 1° (the response's siteRegion)."""
    lat_deg: float
    lon_deg: float

    @staticmethod
    def of(region: Any) -> "Site | None":
        if not isinstance(region, dict):
            return None
        lat, lon = region.get("lat"), region.get("lon")
        if not all(isinstance(v, (int, float)) and math.isfinite(v) for v in (lat, lon)):
            return None
        if not (-90 <= lat <= 90 and -180 <= lon <= 180):
            return None
        # Rounded again here: whatever the item holds, nothing finer than 1° is ever used.
        return Site(float(round(lat)), float(round(lon)))


def barycentric(times: list[datetime], ra_deg: float, dec_deg: float, site: Site | None
                ) -> tuple[list[float], list[float | None]]:
    """(BJD_TDB, airmass) for each UTC instant. Without a site, BJD_TDB uses the geocentre (error up to 21 ms:
    Earth's radius ÷ c) and airmass is None."""
    if not times:
        return [], []
    _configure()
    import astropy.units as u
    from astropy.coordinates import AltAz, EarthLocation, SkyCoord
    from astropy.time import Time

    target = SkyCoord(ra=ra_deg * u.deg, dec=dec_deg * u.deg, frame="icrs")
    location = (EarthLocation.from_geodetic(lon=site.lon_deg * u.deg, lat=site.lat_deg * u.deg, height=0 * u.m)
                if site else EarthLocation.from_geocentric(0, 0, 0, unit=u.m))
    t = Time([jd_utc(x) for x in times], format="jd", scale="utc", location=location)
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")  # degraded IERS accuracy far in the future: sub-millisecond here
        ltt = t.light_travel_time(target, kind="barycentric", ephemeris="builtin")
        bjd = (t.tdb + ltt)
        # A float64 JD resolves about 40 µs: well inside the 0.4 ms the rounded site allows.
        values = [float(a) + float(b) for a, b in zip(bjd.jd1, bjd.jd2)]
        airmass: list[float | None] = [None] * len(times)
        if site is not None:
            alt = target.transform_to(AltAz(obstime=t, location=location)).alt.deg
            airmass = [airmass_of(float(a)) for a in alt]
    return values, airmass


def airmass_of(altitude_deg: float) -> float | None:
    """Pickering (2002)'s airmass for an apparent altitude, None below MIN_ALTITUDE_DEG. Within 0.1 % of the secant
    above 30°, and finite near the horizon."""
    if not math.isfinite(altitude_deg) or altitude_deg < MIN_ALTITUDE_DEG:
        return None
    h = altitude_deg
    return 1.0 / math.sin(math.radians(h + 244.0 / (165.0 + 47.0 * h ** 1.1)))
