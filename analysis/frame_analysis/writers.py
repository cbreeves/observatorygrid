# SPDX-License-Identifier: Apache-2.0
"""analysis.json and analysis.csv (docs/design/frame-analysis.md §3, §4): the document validated against the schema;
the CSV's columns from the schema's x-csvColumns, so the API and site export the same columns. Text cells that a
spreadsheet would run as a formula (file and entry names are untrusted) are prefixed with an apostrophe."""
from __future__ import annotations

import csv
import io
import json
import math
from pathlib import Path
from typing import Any

from . import schema

_FORMULA_START = ("=", "+", "-", "@", "\t", "\r")


def document(rows: list[dict[str, Any]], summary: dict[str, Any]) -> dict[str, Any]:
    doc = {"schemaVersion": schema.schema_version(), "summary": summary, "rows": rows}
    schema.validate(doc, "document")
    return doc


def to_json(rows: list[dict[str, Any]], summary: dict[str, Any]) -> str:
    return json.dumps(document(rows, summary), ensure_ascii=False, allow_nan=False, indent=1) + "\n"


def _get(row: dict[str, Any], path: str) -> Any:
    v: Any = row
    for key in path.split("."):
        if not isinstance(v, dict):
            return None
        v = v.get(key)
    return v


def _cell(v: Any) -> str:
    if v is None:
        return ""
    if isinstance(v, bool):
        return "true" if v else "false"
    if isinstance(v, float):
        return repr(v) if math.isfinite(v) else ""
    if isinstance(v, int):
        return str(v)
    if isinstance(v, list):
        v = ";".join(_item(x) for x in v)
    s = str(v)
    return "'" + s if s.startswith(_FORMULA_START) else s


def _item(x: Any) -> str:
    """A list element: flags as they are; an object (a channel's statistics) as `name=value` pairs, e.g.
    `channel=R median=512.0 noiseAdu=5.0 relativeToGreen=1.02`."""
    if isinstance(x, dict):
        return " ".join(f"{k}={_cell(val)}" for k, val in x.items())
    return str(x)


def to_csv(rows: list[dict[str, Any]]) -> str:
    columns = schema.csv_columns()
    buf = io.StringIO()
    w = csv.writer(buf, lineterminator="\n")
    w.writerow(columns)
    for row in rows:
        schema.validate(row, "row")
        w.writerow([_cell(_get(row, c)) for c in columns])
    return buf.getvalue()


def write(directory: Path, rows: list[dict[str, Any]], summary: dict[str, Any]) -> tuple[Path, Path]:
    """Writes DIRECTORY/analysis.json and analysis.csv."""
    j, c = directory / "analysis.json", directory / "analysis.csv"
    j.write_text(to_json(rows, summary), encoding="utf-8")
    c.write_text(to_csv(rows), encoding="utf-8")
    return j, c
