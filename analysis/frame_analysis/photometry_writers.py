# SPDX-License-Identifier: Apache-2.0
"""photometry.csv, photometry.json and comparison-stars.csv for the archive (docs/design/photometry.md §4; T-104).

- `photometry.csv`: one line per frame and series, every row field (PHOT_ROW_FIELDS) in order; lists joined with `;`,
  the calibration record as `name=value` pairs. Text cells a spreadsheet would run as a formula are prefixed with
  an apostrophe (file names are untrusted), as in analysis.csv.
- `photometry.json`: the summary and the rows, with the comparison-star sources' credit lines.
- `comparison-stars.csv`: each series's ensemble and check star, with catalogue identifiers and magnitudes when a
  comparison-star source matched them.
"""
from __future__ import annotations

import csv
import io
import json
from typing import Any

from .photometry_task import PHOT_ROW_FIELDS, PHOTOMETRY_SCHEMA_VERSION
from .writers import _cell

#: The credit lines of each comparison-star source, as shared/photometry/comparison-sources.ts COMPARISON_SOURCES
#: (shared/test/photometry-results.test.ts checks they are the same).
COMPARISON_CREDITS: dict[str, tuple[str, ...]] = {
    "aavso-vsp": (
        "Comparison-star sequences from the AAVSO Variable Star Plotter (VSP), American Association of Variable "
        "Star Observers, aavso.org",
        "This research was made possible through the use of the AAVSO Photometric All-Sky Survey (APASS), funded "
        "by the Robert Martin Ayers Sciences Fund and NSF AST-1412587",
    ),
}
PHOTOMETRY_FILES = ("photometry.csv", "photometry.json", "comparison-stars.csv")
COMPARISON_COLUMNS = ("series", "target", "filter", "id", "role", "x", "y", "raDeg", "decDeg", "referenceFlux",
                      "scatter", "source", "auid", "label", "chartId", "band", "mag", "magErr")


def credits(summary: dict[str, Any]) -> list[str]:
    lines: list[str] = []
    for source in summary.get("comparisonSources") or []:
        for line in COMPARISON_CREDITS.get(source, ()):
            if line not in lines:
                lines.append(line)
    return lines


def _flat(v: Any) -> Any:
    if isinstance(v, dict):
        return " ".join(f"{k}={_flat_item(x)}" for k, x in v.items())
    return v


def _flat_item(x: Any) -> str:
    if isinstance(x, list):
        return ",".join(str(i) for i in x)
    return _cell(x)


def to_csv(rows: list[dict[str, Any]]) -> str:
    buf = io.StringIO()
    w = csv.writer(buf, lineterminator="\n")
    w.writerow(PHOT_ROW_FIELDS)
    for row in rows:
        w.writerow([_cell(_flat(row.get(c))) for c in PHOT_ROW_FIELDS])
    return buf.getvalue()


def to_json(rows: list[dict[str, Any]], summary: dict[str, Any]) -> str:
    doc = {"schemaVersion": PHOTOMETRY_SCHEMA_VERSION, "credits": credits(summary), "summary": summary,
           "rows": rows}
    return json.dumps(doc, ensure_ascii=False, allow_nan=False, indent=1) + "\n"


def comparison_csv(summary: dict[str, Any]) -> str:
    buf = io.StringIO()
    w = csv.writer(buf, lineterminator="\n")
    w.writerow(COMPARISON_COLUMNS)
    for s in summary.get("series") or []:
        stars = [("ensemble", e) for e in s.get("ensemble") or []]
        if s.get("check"):
            stars.append(("check" if not s["check"].get("inEnsemble") else "check (in ensemble)", s["check"]))
        for role, e in stars:
            cat = e.get("catalog") or {}
            w.writerow([_cell(v) for v in (
                s.get("index"), (s.get("target") or {}).get("name"), s.get("filter"), e.get("id"), role, e.get("x"),
                e.get("y"), e.get("raDeg"), e.get("decDeg"), e.get("referenceFlux"), e.get("scatter"),
                cat.get("source"), cat.get("auid"), cat.get("label"), cat.get("chartId"), cat.get("band"),
                cat.get("mag"), cat.get("magErr"))])
    return buf.getvalue()


def files(rows: list[dict[str, Any]], summary: dict[str, Any]) -> dict[str, bytes]:
    """The three archive members, by name (PHOTOMETRY_FILES order)."""
    return {
        "photometry.csv": to_csv(rows).encode("utf-8"),
        "photometry.json": to_json(rows, summary).encode("utf-8"),
        "comparison-stars.csv": comparison_csv(summary).encode("utf-8"),
    }
