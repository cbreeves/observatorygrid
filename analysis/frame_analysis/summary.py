# SPDX-License-Identifier: Apache-2.0
"""The response's summary (docs/design/frame-analysis.md §3): counts per type; per target and filter the frames,
integration (from the header's exposure, and named so), median FWHM, HFR and SNR and the solved fraction; and a
calibration overview with the darks' signal against exposure and the masters per type; the counts of stacked lights
and videos. A stacked light's EXPTIME is often the total of its frames, so stacked lights count as frames of their
group but not towards its integration. Calibration completeness per science group and the count of rows per
quality flag come from quality.py (run quality.apply on the rows first so they carry their flags). Nothing that
could identify the observer's site."""
from __future__ import annotations

import statistics
from typing import Any

import numpy as np

from . import quality, schema

FRAME_TYPES = ("science", "bias", "dark", "flat", "dark-flat", "other")


def _median(values: list[float | None]) -> float | None:
    v = [x for x in values if x is not None]
    return float(statistics.median(v)) if v else None


def _split_group(group: str | None) -> tuple[str | None, str | None]:
    if not group:
        return None, None
    target, _, filt = group.partition("/")
    return target.strip() or None, filt.strip() or None


def _filter(row: dict[str, Any]) -> str | None:
    hint = (row.get("headerHints") or {}).get("filter")
    return hint or _split_group(row.get("group"))[1]


def dark_signal(rows: list[dict[str, Any]]) -> dict[str, Any] | None:
    """Least-squares line through the darks' measured medians against their header exposure (≥ 2 exposures)."""
    points = [(r["headerHints"]["exposureSeconds"], r["image"]["median"]) for r in rows
              if r["status"] == "analyzed" and r["frameType"] == "dark" and r["headerHints"]
              and r["headerHints"]["exposureSeconds"] is not None]
    if len({x for x, _ in points}) < 2:
        return None
    x, y = np.array(points, dtype=float).T
    slope, intercept = np.polyfit(x, y, 1)
    return {"slopeAduPerSecond": float(slope), "interceptAdu": float(intercept), "frames": len(points)}


def summarize(rows: list[dict[str, Any]]) -> dict[str, Any]:
    by_type = {t: 0 for t in (*FRAME_TYPES, "unknown")}
    for r in rows:
        by_type[r["frameType"] or "unknown"] += 1
    analyzed = [r for r in rows if r["status"] == "analyzed"]

    groups: dict[tuple[str | None, str | None], list[dict[str, Any]]] = {}
    for r in analyzed:
        if r["frameType"] == "science":
            key = (_split_group(r["group"])[0], _filter(r))
            groups.setdefault(key, []).append(r)
    group_rows = []
    for (target, filt), members in sorted(groups.items(), key=lambda kv: (kv[0][0] or "", kv[0][1] or "")):
        exposures = [m["headerHints"]["exposureSeconds"] for m in members
                     if m["headerHints"] and m["headerHints"]["exposureSeconds"] is not None and not m.get("stack")]
        sci = [m["science"] for m in members]
        group_rows.append({
            "target": target, "filter": filt, "frames": len(members),
            "integrationSecondsFromHeader": float(sum(exposures)) if exposures else None,
            "medianFwhmPx": _median([s["fwhmPx"] for s in sci]),
            "medianFwhmArcsec": _median([s["fwhmArcsec"] for s in sci]),
            "medianHfrPx": _median([s["hfrPx"] for s in sci]),
            "medianSnr": _median([s["medianSnr"] for s in sci]),
            "solvedFraction": sum(s["solve"]["status"] == "solved" for s in sci) / len(sci),
        })

    darks = [r for r in analyzed if r["frameType"] == "dark"]
    flats = [r for r in analyzed if r["frameType"] == "flat"]
    summary = {
        "schemaVersion": schema.schema_version(),
        "rows": len(rows),
        "analyzed": len(analyzed),
        "failed": sum(r["status"] == "failed" for r in rows),
        "skipped": sum(r["status"] == "skipped" for r in rows),
        "byType": by_type,
        "groups": group_rows,
        "calibration": {
            "darkExposuresSecondsFromHeader": sorted({float(r["headerHints"]["exposureSeconds"]) for r in darks
                                                      if r["headerHints"]["exposureSeconds"] is not None}),
            "flatFilters": sorted({f for r in flats if (f := _filter(r))}),
            "medianReadNoiseAdu": _median([r["bias"]["readNoiseAdu"] for r in analyzed
                                           if r["frameType"] == "bias" and r["bias"]]),
            "darkSignal": dark_signal(rows),
            "masters": {t: sum(1 for r in analyzed if r["frameType"] == t and (r.get("stack") or {}).get("kind")
                               == "master") for t in ("bias", "dark", "flat", "dark-flat")},
            "completeness": quality.completeness(rows),
        },
        "flagged": {f: sum(1 for r in rows if f in r["flags"]) for f in quality.FLAGS},
        "stacked": sum(1 for r in analyzed if (r.get("stack") or {}).get("kind") == "stacked"),
        "videos": sum(1 for r in analyzed if r.get("video")),
    }
    schema.validate(summary, "summary")
    return summary
