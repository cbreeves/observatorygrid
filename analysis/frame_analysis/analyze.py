# SPDX-License-Identifier: Apache-2.0
"""Rows of the results table (docs/design/frame-analysis.md §3): a file or zip entry → one row per frame, or one
row saying why it was not analyzed. A bad file never stops the run: reader failures become `failed` or `skipped`
rows, and anything unexpected becomes an `internal-error` row. Every row is validated against the schema.

Measured fields come from the pixels (stats, detect, astap); header values go only into `headerHints`, the solver's
position hint and the mismatch flags (decision 1).
"""
from __future__ import annotations

import tempfile
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path
from typing import Any, BinaryIO

from . import astap, detect, schema, stats, zipstream
from .hints import header_hints, header_wcs_center, image_type_hint
from .readers import Frame, ReadFailure, read_frames

SKIP_CODES = {"unsupported-format", "unsafe-path", "executable", "encrypted", "zip-limit", "too-large"}
CATEGORIES = {"science", "bias", "dark", "flat", "dark-flat", "other"}


@dataclass(frozen=True)
class Context:
    """What the analysis knows besides the pixels: the request's target (RA, Dec in degrees), the committed
    train's pixel scale, the solver (None: plate solving is not available) and a scratch directory."""
    target: tuple[float, float] | None = None
    scale_arcsec: float | None = None
    solver: astap.SolverConfig | None = astap.SolverConfig()
    scratch: Path | None = None


def base_row(file_id: str, name: str, *, entry: str | None = None, group: str | None = None,
             part: str | None = None, sha256: str | None = None) -> dict[str, Any]:
    return {
        "schemaVersion": schema.schema_version(), "fileId": file_id, "entry": entry, "part": part, "name": name,
        "group": group, "status": "analyzed", "reason": None, "frameType": None, "typeMethod": None,
        "sha256": sha256, "image": None, "science": None, "bias": None, "dark": None, "flat": None,
        "headerHints": None, "flags": [],
    }


def not_analyzed(row: dict[str, Any], code: str, message: str) -> dict[str, Any]:
    row = dict(row, status="skipped" if code in SKIP_CODES else "failed", reason={"code": code, "message": message})
    schema.validate(row, "row")
    return row


def analyze_frame(frame: Frame, row: dict[str, Any], *, category: str | None, type_path: str,
                  context: Context) -> dict[str, Any]:
    """Fills ROW (from base_row) with the frame's measurements."""
    row = dict(row, part=frame.part)
    hints = header_hints(frame.header)
    row["headerHints"] = hints
    row["image"] = stats.image_stats(frame.pixels, frame.sample_type, frame.saturation)
    field = None
    if category is None or category == "science":
        science, field = stats.science_stats(frame.pixels, frame.saturation)
    kind, method = detect.decide_type(category=category, path=type_path, pixels=frame.pixels,
                                      saturation=frame.saturation, image_type=hints["imageType"], field=field)
    row["frameType"], row["typeMethod"] = kind, method
    flags: list[str] = []
    if kind == "science":
        if field is None:
            science, field = stats.science_stats(frame.pixels, frame.saturation)
        header_center = header_wcs_center(frame.header, frame.width, frame.height) if hints["wcs"] else None
        science["solve"] = _solve(frame, context, header_center)
        scale = science["solve"]["scaleArcsecPerPx"] or context.scale_arcsec
        if science["fwhmPx"] is not None and scale:
            science["fwhmArcsec"] = science["fwhmPx"] * scale
        if astap.header_wcs_disagrees(science["solve"], header_center):
            flags.append("header-wcs-mismatch")
        row["science"] = science
    elif kind == "bias":
        row["bias"] = stats.bias_stats(frame.pixels)
    elif kind in ("dark", "dark-flat"):
        row["dark"] = stats.dark_stats(frame.pixels)
    elif kind == "flat":
        row["flat"] = stats.flat_stats(frame.pixels, frame.saturation)
    hinted = image_type_hint(hints["imageType"])
    if hinted and kind and hinted != kind:
        flags.append("image-type-mismatch")
    row["flags"] = flags
    schema.validate(row, "row")
    return row


def _solve(frame: Frame, context: Context, header_center: tuple[float, float] | None) -> dict:
    hints = astap.build_hints(target=context.target, header_center=header_center,
                              scale_arcsec=context.scale_arcsec, height_px=frame.height)
    if isinstance(hints, dict):
        return hints
    if context.solver is None:
        return astap.not_solved("solver-missing", "Plate solving is not available.", hints.source)
    return astap.solve(frame.pixels, hints, config=context.solver, target=context.target, scratch=context.scratch)


def analyze_file(path: Path, *, file_id: str, name: str, context: Context, group: str | None = None,
                 category: str | None = None, entry: str | None = None, sha256: str | None = None) -> list[dict]:
    """The rows for one file on disk (frames mode, or an extracted zip entry with ENTRY set)."""
    if category is not None and category not in CATEGORIES:
        raise ValueError(f"unknown category {category!r}")
    row = base_row(file_id, name, entry=entry, group=group, sha256=sha256)
    type_path = entry or name
    rows: list[dict] = []
    try:
        for frame in read_frames(path, name):
            try:
                rows.append(analyze_frame(frame, row, category=category, type_path=type_path, context=context))
            except ReadFailure as failure:
                rows.append(not_analyzed(dict(row, part=frame.part), failure.code, failure.message))
    except ReadFailure as failure:
        rows.append(not_analyzed(row, failure.code, failure.message))
    except MemoryError:
        rows.append(not_analyzed(row, "too-large", "The image is too large to analyze."))
    except Exception:  # noqa: BLE001 — one bad file must not stop the run (design §8)
        rows.append(not_analyzed(row, "internal-error", "The file could not be analyzed."))
    if not rows:
        rows.append(not_analyzed(row, "empty", "The file holds no image."))
    return rows


def analyze_zip(fp: BinaryIO, size: int, *, file_id: str, context: Context,
                scratch: Path | None = None) -> Iterator[dict]:
    """Rows for every entry of a zip read through FP (e.g. a zipstream.S3RangeReader), one entry on disk at a time."""
    try:
        zf = zipstream.open_zip(fp, size)
    except ReadFailure as failure:
        yield not_analyzed(base_row(file_id, "archive.zip"), failure.code, failure.message)
        return
    with zf, tempfile.TemporaryDirectory(prefix="zip-", dir=scratch or context.scratch) as tmp:
        for entry in zipstream.entries(zf):
            row = base_row(file_id, entry.name, entry=entry.path, group=entry.folder)
            if entry.skip:
                yield not_analyzed(row, *entry.skip)
                continue
            # The stored path is never used on the file system; the reader is chosen by the entry's name.
            dest = Path(tmp) / f"entry-{entry.index}"
            try:
                digest = zipstream.extract(zf, entry, dest)
            except ReadFailure as failure:
                yield not_analyzed(row, failure.code, failure.message)
                continue
            try:
                yield from analyze_file(dest, file_id=file_id, name=entry.name, context=context, group=entry.folder,
                                        entry=entry.path, sha256=digest)
            finally:
                dest.unlink(missing_ok=True)
