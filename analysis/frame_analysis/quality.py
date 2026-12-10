# SPDX-License-Identifier: Apache-2.0
"""Quality flags (docs/design/frame-analysis.md §3.3) and calibration completeness (§3.4), T-099. Both need the
whole response, so they run once every row is written: `apply(rows)` adds each row's `quality` section and flags;
`completeness(rows)` gives the summary's per-group calibration report (summary.summarize calls it).

**The set** for relative checks: the analyzed single science frames (not stacked lights, not videos: §3.2) with
the same target, filter, exposure (header hint) and size. Thresholds:

- `clouds`: with at least SET_MIN_FRAMES frames in the set, the flux of the frame's brightest stars
  (`science.brightStarFlux`) is at most CLOUD_FLUX_RATIO of the set's median, its star count at most CLOUD_COUNT_RATIO of the set's median, and its
  background is not below the set's median (clouds dim the stars while moonlight or skyglow on them keeps or
  raises the background; a frame with no stars at all counts when the set's median is at least CLOUD_MIN_STARS).
- `trail`: one or more trails measured in the frame (trails.py), any science row.
- `elongated`: the median star eccentricity is above ELONGATED_ECCENTRICITY (minor/major axis about 0.8 or less),
  any science row. The direction, when the stars agree on one, is `science.elongationAngleDeg`.
- `drift`: the solved field center moved more than DRIFT_FOV_FRACTION of the shorter side of the field since the
  previous solved frame of the same target, in capture order (DATE-OBS hints, when every frame of the target has
  one; else upload order). Dithering usually moves the field by a few tens of pixels, well under that.
- `focus`: with at least two frames in the set, the FWHM is at least FOCUS_RATIO × the set's smallest FWHM.
- `duplicate`: the same SHA-256 as a row of another file, or identical size and pixel statistics (median, mean,
  standard deviation, min, max) as an earlier row; the later row is flagged and names the earlier one.

**Completeness** (§3.4): science groups are the single science frames with the same target, filter, binning hint,
measured size and colour layout, then clustered by exposure (±EXPOSURE_TOLERANCE) and sensor temperature
(±TEMPERATURE_TOLERANCE_C). For each group: darks of the same size and binning, exposure and temperature
(`matched`), or darks at the temperature with a bias to scale them (`scalable`); flats of the same size, binning
and filter; and for single flats, dark-flats (exposure within tolerance of the flats', when both are known) or a
bias. Masters count like single frames. A value missing from a header is not compared (and the message says so),
except the lights' exposure, without which darks can't be matched (`unknown`). RGB and non-RGB frames never match.
"""
from __future__ import annotations

import math
import statistics
from collections.abc import Callable, Iterable
from datetime import datetime, timezone
from typing import Any

SET_MIN_FRAMES = 3
CLOUD_FLUX_RATIO = 0.7
CLOUD_COUNT_RATIO = 0.8
CLOUD_MIN_STARS = 10
ELONGATED_ECCENTRICITY = 0.6
DRIFT_FOV_FRACTION = 0.05
FOCUS_RATIO = 1.5
EXPOSURE_TOLERANCE = 0.01
TEMPERATURE_TOLERANCE_C = 2.0

FLAGS = ("clouds", "trail", "elongated", "drift", "focus", "duplicate")
_FLAG_ORDER = ("image-type-mismatch", "header-wcs-mismatch", *FLAGS)


# ------------------------------------------------------------------------------------------ helpers


def _hint(row: dict[str, Any], key: str) -> Any:
    return (row.get("headerHints") or {}).get(key)


def _split_group(group: str | None) -> tuple[str | None, str | None]:
    if not group:
        return None, None
    target, _, filt = group.partition("/")
    return target.strip() or None, filt.strip() or None


def target_of(row: dict[str, Any]) -> str | None:
    return _split_group(row.get("group"))[0]


def filter_of(row: dict[str, Any]) -> str | None:
    """The FILTER hint, else the group's second part (as the summary groups do)."""
    return _hint(row, "filter") or _split_group(row.get("group"))[1]


def _same_filter(a: str | None, b: str | None) -> bool:
    return (a or "").strip().casefold() == (b or "").strip().casefold()


def _size(row: dict[str, Any]) -> tuple[int, int]:
    return row["image"]["width"], row["image"]["height"]


def _layout(row: dict[str, Any]) -> str:
    return (row.get("color") or {}).get("layout") or "mono"


def _single_science(row: dict[str, Any]) -> bool:
    return (row["status"] == "analyzed" and row["frameType"] == "science" and row.get("science") is not None
            and row.get("stack") is None and row.get("video") is None)


def _exposure_key(e: float | None) -> float | None:
    return None if e is None else round(e, 3)


def _ratio(value: float | None, reference: float | None) -> float | None:
    if value is None or reference is None or not reference > 0:
        return None
    r = value / reference
    return float(r) if math.isfinite(r) else None


def _label(row: dict[str, Any]) -> str:
    name = row.get("entry") or row["name"]
    return f"{name} ({row['part']})" if row.get("part") else name


def _time(row: dict[str, Any]) -> datetime | None:
    v = _hint(row, "dateObs")
    if not v:
        return None
    try:
        t = datetime.fromisoformat(v.replace("Z", "+00:00"))
    except ValueError:
        return None
    return t if t.tzinfo is None else t.astimezone(timezone.utc).replace(tzinfo=None)  # DATE-OBS is UTC


def separation_arcsec(ra1: float, dec1: float, ra2: float, dec2: float) -> float:
    """Great-circle distance (haversine), arcseconds."""
    p1, p2 = math.radians(dec1), math.radians(dec2)
    dp, dl = p2 - p1, math.radians(ra2 - ra1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return math.degrees(2 * math.asin(min(1.0, math.sqrt(a)))) * 3600.0


def _median(values: Iterable[float | None]) -> float | None:
    v = [x for x in values if x is not None]
    return float(statistics.median(v)) if v else None


# ------------------------------------------------------------------------------------------ per-frame flags


def empty_quality() -> dict[str, Any]:
    return {"starCountRatio": None, "starFluxRatio": None, "backgroundRatio": None, "fwhmRatioToBest": None,
            "driftArcsec": None, "duplicateOf": None}


def apply(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """New rows with `quality` filled for every analyzed row and the quality flags set (§3.3); other flags kept."""
    out = [dict(r, flags=[f for f in r["flags"] if f not in FLAGS]) for r in rows]
    flags: list[set[str]] = [set() for _ in out]
    for i, r in enumerate(out):
        r["quality"] = empty_quality() if r["status"] == "analyzed" else None
        sci = r.get("science") if r["status"] == "analyzed" else None
        if sci:
            if sci["trails"] > 0:
                flags[i].add("trail")
            if sci["eccentricity"] is not None and sci["eccentricity"] > ELONGATED_ECCENTRICITY:
                flags[i].add("elongated")
    _relative(out, flags)
    _drift(out, flags)
    _duplicates(out, flags)
    for r, f in zip(out, flags):
        r["flags"] = [x for x in _FLAG_ORDER if x in set(r["flags"]) | f]
    return out


def _relative(rows: list[dict[str, Any]], flags: list[set[str]]) -> None:
    sets: dict[tuple, list[int]] = {}
    for i, r in enumerate(rows):
        if _single_science(r):
            key = (target_of(r), (filter_of(r) or "").casefold(), _exposure_key(_hint(r, "exposureSeconds")), _size(r))
            sets.setdefault(key, []).append(i)
    for members in sets.values():
        sci = [rows[i]["science"] for i in members]
        best = min((s["fwhmPx"] for s in sci if s["fwhmPx"] is not None), default=None)
        if len(members) >= 2:
            for i, s in zip(members, sci):
                q = rows[i]["quality"]
                q["fwhmRatioToBest"] = _ratio(s["fwhmPx"], best)
                if q["fwhmRatioToBest"] is not None and q["fwhmRatioToBest"] >= FOCUS_RATIO:
                    flags[i].add("focus")
        if len(members) < SET_MIN_FRAMES:
            continue
        count = _median(s["starCount"] for s in sci)
        flux = _median(s["brightStarFlux"] for s in sci)
        bkg = _median(s["backgroundMedian"] for s in sci)
        for i, s in zip(members, sci):
            q = rows[i]["quality"]
            q["starCountRatio"] = _ratio(s["starCount"], count)
            q["starFluxRatio"] = _ratio(s["brightStarFlux"], flux)
            q["backgroundRatio"] = _ratio(s["backgroundMedian"], bkg)
            background_holds = bkg is not None and s["backgroundMedian"] >= bkg
            dimmed = (q["starFluxRatio"] is not None and q["starFluxRatio"] <= CLOUD_FLUX_RATIO
                      and q["starCountRatio"] is not None and q["starCountRatio"] <= CLOUD_COUNT_RATIO)
            starless = s["starCount"] == 0 and count is not None and count >= CLOUD_MIN_STARS
            if background_holds and (dimmed or starless):
                flags[i].add("clouds")


def _drift(rows: list[dict[str, Any]], flags: list[set[str]]) -> None:
    targets: dict[str | None, list[int]] = {}
    for i, r in enumerate(rows):
        if _single_science(r) and r["science"]["solve"]["status"] == "solved":
            targets.setdefault(target_of(r), []).append(i)
    for members in targets.values():
        times = [_time(rows[i]) for i in members]
        if all(t is not None for t in times):
            members = [i for _, i in sorted(zip(times, members), key=lambda p: p[0])]  # stable: upload order on ties
        for prev, cur in zip(members, members[1:]):
            a, b = rows[prev]["science"]["solve"], rows[cur]["science"]["solve"]
            if None in (a["raDeg"], a["decDeg"], b["raDeg"], b["decDeg"]):
                continue
            d = separation_arcsec(a["raDeg"], a["decDeg"], b["raDeg"], b["decDeg"])
            rows[cur]["quality"]["driftArcsec"] = d
            sides = [x for x in (b["fovWidthDeg"], b["fovHeightDeg"]) if x]
            if sides and d > DRIFT_FOV_FRACTION * min(sides) * 3600.0:
                flags[cur].add("drift")


def _duplicates(rows: list[dict[str, Any]], flags: list[set[str]]) -> None:
    by_hash: dict[tuple[str, str | None], int] = {}
    by_stats: dict[tuple, int] = {}
    for i, r in enumerate(rows):
        if r["status"] != "analyzed":
            continue
        first = None
        if r.get("sha256"):
            # The same bytes as another file: its row for the same part (HDU or plane) is the original.
            j = by_hash.setdefault((r["sha256"], r.get("part")), i)
            first = j if j != i else None
        im = r["image"]
        key = (im["width"], im["height"], im["median"], im["mean"], im["std"], im["min"], im["max"])
        j = by_stats.setdefault(key, i)
        if first is None and j != i:
            first = j
        if first is not None:
            flags[i].add("duplicate")
            r["quality"]["duplicateOf"] = _label(rows[first])


# ------------------------------------------------------------------------------------------ completeness


def _fmt(x: float) -> str:
    return f"{x:g}"


def _cluster(items: list[Any], value: Callable[[Any], float | None], close: Callable[[float, float], bool],
             ) -> list[list[Any]]:
    """ITEMS grouped by VALUE: sorted, a new cluster whenever a value isn't CLOSE to its cluster's first; items
    without a value form their own cluster."""
    known = sorted((it for it in items if value(it) is not None), key=lambda it: value(it))
    out: list[list[Any]] = []
    for it in known:
        if out and close(value(out[-1][0]), value(it)):
            out[-1].append(it)
        else:
            out.append([it])
    unknown = [it for it in items if value(it) is None]
    return out + ([unknown] if unknown else [])


def _exposure_close(a: float, b: float) -> bool:
    return abs(a - b) <= EXPOSURE_TOLERANCE * max(abs(a), abs(b))


def _temperature_close(a: float, b: float) -> bool:
    return abs(a - b) <= TEMPERATURE_TOLERANCE_C


def _check(status: str, frames: list[dict[str, Any]] | None = None, message: str | None = None) -> dict[str, Any]:
    frames = frames or []
    if message is not None and len(message) > 500:
        message = message[:499] + "…"
    return {"status": status, "frames": len(frames),
            "masters": sum(1 for f in frames if (f.get("stack") or {}).get("kind") == "master"),
            "message": message}


def _fits_frame(cal: dict[str, Any], size: tuple[int, int], binning: str | None, layout: str) -> bool:
    """Same measured size, binning (when both headers say), and RGB-ness."""
    b = _hint(cal, "binning")
    return (_size(cal) == size and (binning is None or b is None or b == binning)
            and (_layout(cal) == "rgb") == (layout == "rgb"))


def science_groups(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """The completeness groups (module docstring), in report order: each a dict with `target`, `filter`,
    `binning`, `size`, `layout`, `lights` (rows) and `byType` (the analyzed calibration rows by type). Shared with
    calibration.py, which applies what completeness reports."""
    analyzed = [r for r in rows if r["status"] == "analyzed"]
    by_type = {t: [r for r in analyzed if r["frameType"] == t] for t in ("bias", "dark", "flat", "dark-flat")}
    base: dict[tuple, list[dict[str, Any]]] = {}
    for r in analyzed:
        if _single_science(r):
            key = (target_of(r), filter_of(r), _hint(r, "binning"), _size(r), _layout(r))
            base.setdefault(key, []).append(r)
    groups = []
    for (target, filt, binning, size, layout), members in sorted(
            base.items(), key=lambda kv: (kv[0][0] or "", kv[0][1] or "", kv[0][2] or "", kv[0][3], kv[0][4])):
        for by_exposure in _cluster(members, lambda r: _hint(r, "exposureSeconds"), _exposure_close):
            for by_temp in _cluster(by_exposure, lambda r: _hint(r, "sensorTemperatureC"), _temperature_close):
                groups.append({"target": target, "filter": filt, "binning": binning, "size": size, "layout": layout,
                               "lights": by_temp, "byType": by_type})
    return groups


def completeness(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [_group(g["lights"], g["target"], g["filter"], g["binning"], g["size"], g["layout"], g["byType"])
            for g in science_groups(rows)]


def _group(lights: list[dict[str, Any]], target: str | None, filt: str | None, binning: str | None,
           size: tuple[int, int], layout: str, by_type: dict[str, list[dict[str, Any]]]) -> dict[str, Any]:
    exposure = _median(_hint(r, "exposureSeconds") for r in lights)
    temperature = _median(_hint(r, "sensorTemperatureC") for r in lights)
    darks, _ = match_darks(exposure, temperature, binning, size, layout, by_type)
    flats, matched_flats = match_flats(filt, binning, size, layout, by_type)
    flat_cal, _ = match_flat_calibration(matched_flats, binning, size, layout, by_type)
    fixes = _fixes(darks, flats, flat_cal, exposure, temperature, filt, binning, size)
    states = (darks["status"], flats["status"], flat_cal["status"])
    if all(s in ("matched", "scalable", "not-needed") for s in states):
        status = "complete"
    elif any(s in ("missing", "mismatched") for s in states):
        status = "incomplete"
    else:
        status = "unknown"
    return {
        "target": target, "filter": filt, "binningFromHeader": binning, "exposureSecondsFromHeader": exposure,
        "temperatureCFromHeader": temperature, "width": size[0], "height": size[1], "layout": layout,
        "frames": len(lights), "status": status, "darks": darks, "flats": flats, "flatCalibration": flat_cal,
        "fixes": fixes,
    }


def match_darks(exposure: float | None, temperature: float | None, binning: str | None, size: tuple[int, int],
                layout: str, by_type: dict[str, list[dict[str, Any]]]) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    """(the darks check, the darks that fit: those of the lights' exposure when `matched`, every dark at the
    temperature with an exposure when `scalable`, else none)."""
    all_darks = by_type["dark"]
    if not all_darks:
        return _check("missing", message="No darks."), []
    fitting = [d for d in all_darks if _fits_frame(d, size, binning, layout)]
    if not fitting:
        return _check("mismatched", message="No dark has the lights' size, binning and colour layout."), []
    notes = []
    if temperature is None:
        notes.append("The lights' headers give no sensor temperature: not compared.")
    elif any(_hint(d, "sensorTemperatureC") is None for d in fitting):
        notes.append("Some darks give no sensor temperature: not compared for those.")

    def temp_ok(d: dict[str, Any]) -> bool:
        t = _hint(d, "sensorTemperatureC")
        return temperature is None or t is None or _temperature_close(t, temperature)

    if exposure is None:
        return _check("unknown", message="The lights' headers give no exposure, so darks can't be matched."), []
    at_temp = [d for d in fitting if temp_ok(d)]
    exact = [d for d in at_temp if _hint(d, "exposureSeconds") is not None
             and _exposure_close(_hint(d, "exposureSeconds"), exposure)]
    if exact:
        return _check("matched", exact, " ".join(notes) or None), exact
    bias = [b for b in by_type["bias"] if _fits_frame(b, size, binning, layout)]
    scalable = [d for d in at_temp if _hint(d, "exposureSeconds") is not None]
    if scalable and bias:
        message = " ".join(
            [f"No darks of {_fmt(exposure)} s; darks of other exposures can be scaled with the bias.", *notes])
        return _check("scalable", scalable + bias, message), scalable
    same_exposure = [d for d in fitting if _hint(d, "exposureSeconds") is not None
                     and _exposure_close(_hint(d, "exposureSeconds"), exposure)]
    if same_exposure and temperature is not None:
        temps = sorted({_hint(d, "sensorTemperatureC") for d in same_exposure} - {None})
        return _check("mismatched", message=(
            f"The darks of {_fmt(exposure)} s were taken at {', '.join(_fmt(t) for t in temps)} °C; the lights at "
            f"{_fmt(temperature)} °C (from headers; ±{_fmt(TEMPERATURE_TOLERANCE_C)} °C allowed).")), []
    exposures = sorted({_hint(d, "exposureSeconds") for d in fitting} - {None})
    if not exposures:
        return _check("unknown", message="The darks' headers give no exposure."), []
    return _check("mismatched", message=(
        f"The darks are {', '.join(_fmt(e) for e in exposures)} s and the lights {_fmt(exposure)} s (from headers)"
        + (", and no bias to scale them." if not bias else ", at another sensor temperature."))), []


def match_flats(filt: str | None, binning: str | None, size: tuple[int, int], layout: str,
                by_type: dict[str, list[dict[str, Any]]]) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    flats = by_type["flat"]
    if not flats:
        return _check("missing", message="No flats."), []
    for_filter = [f for f in flats if _same_filter(filter_of(f), filt)]
    matched = [f for f in for_filter if _fits_frame(f, size, binning, layout)]
    if matched:
        return _check("matched", matched), matched
    if for_filter:
        return _check("mismatched", message=(
            f"The flats{' for filter ' + filt if filt else ''} don't have the lights' size, binning and colour "
            "layout.")), []
    others = sorted({filter_of(f) or "no filter" for f in flats})
    what = f"filter {filt}" if filt else "frames without a filter"
    return _check("missing", message=f"No flats for {what} (flats found for: {', '.join(others)})."), []


def match_flat_calibration(flats: list[dict[str, Any]], binning: str | None, size: tuple[int, int], layout: str,
                           by_type: dict[str, list[dict[str, Any]]]) -> tuple[dict[str, Any], dict[str, list]]:
    """(the flat-calibration check, {"dark-flat": [...], "bias": [...]}: the frames that fit the flats)."""
    none: dict[str, list] = {"dark-flat": [], "bias": []}
    if not flats:
        return _check("unknown", message="Checked once there are flats that fit."), none
    exposure = _median(_hint(f, "exposureSeconds") for f in flats)
    dark_flats = [d for d in by_type["dark-flat"] if _fits_frame(d, size, binning, layout)
                  and (exposure is None or _hint(d, "exposureSeconds") is None
                       or _exposure_close(_hint(d, "exposureSeconds"), exposure))]
    bias = [b for b in by_type["bias"] if _fits_frame(b, size, binning, layout)]
    found = {"dark-flat": dark_flats, "bias": bias}
    if all((f.get("stack") or {}).get("kind") == "master" for f in flats):
        return _check("not-needed", message="Master flats: calibrated when they were made."), found
    if dark_flats or bias:
        return _check("matched", dark_flats + bias), found
    return _check("missing", message="No dark-flats or bias for the flats."), found


def _fixes(darks: dict, flats: dict, flat_cal: dict, exposure: float | None, temperature: float | None,
           filt: str | None, binning: str | None, size: tuple[int, int]) -> list[str]:
    at = f" at {_fmt(temperature)} °C" if temperature is not None else ""
    shape = f"{size[0]}×{size[1]} pixels" + (f", binning {binning}" if binning else "")
    out = []
    if darks["status"] in ("missing", "mismatched"):
        if exposure is not None:
            out.append(f"Add darks of {_fmt(exposure)} s{at} ({shape}), or a bias with darks{at} to scale.")
        else:
            out.append(f"Add darks with the lights' exposure{at} ({shape}).")
    elif darks["status"] == "unknown":
        out.append("Record the exposure in the lights' and darks' headers so the darks can be matched.")
    if flats["status"] in ("missing", "mismatched"):
        through = f"through filter {filt}" if filt else "without a filter"
        out.append(f"Add flats taken {through} ({shape}) with the same optical train and focus as the lights.")
    if flat_cal["status"] == "missing":
        out.append(f"Add dark-flats with the flats' exposure, or a bias ({shape}).")
    return out
