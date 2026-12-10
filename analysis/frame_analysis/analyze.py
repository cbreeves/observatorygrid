# SPDX-License-Identifier: Apache-2.0
"""Rows of the results table (docs/design/frame-analysis.md §3): a file or zip entry → one row per image (each
HDU and cube plane), one row per video (statistics are medians over its sampled frames), or one row saying why it was
not analyzed. A bad file never stops the run: reader failures become `failed` or `skipped` rows, and anything
unexpected becomes an `internal-error` row. Every row is validated against the schema.

Measured fields come from the pixels (stats, detect, color, stack, astap); header values go only into `headerHints`,
the solver's position hint, the mismatch flags, and as named hints in `stack` (decision 1). Colour data is measured
as color.py describes (superpixel or green plane); masters and stacked frames as stack.py describes.
"""
from __future__ import annotations

import statistics
import tempfile
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from pathlib import Path
from typing import Any, BinaryIO

import numpy as np

from . import astap, color, convert, detect, schema, stack, stats, zipstream
from .hints import header_hints, header_wcs_center, image_type_hint
from .readers import Frame, ReadFailure, ReadOptions, Video, reader_for

SKIP_CODES = {"unsupported-format", "unsafe-path", "executable", "encrypted", "zip-limit", "too-large"}
CATEGORIES = {"science", "bias", "dark", "flat", "dark-flat", "other"}
CALIBRATION = ("bias", "dark", "flat", "dark-flat")


@dataclass(frozen=True)
class Context:
    """What the analysis knows besides the pixels: the request's target (RA, Dec in degrees), the committed
    train's pixel scale (″ per sensor pixel), the solver (None: plate solving is not available), a scratch
    directory, the conversion programs and the video sampling (every Nth frame, at most so many)."""
    target: tuple[float, float] | None = None
    scale_arcsec: float | None = None
    solver: astap.SolverConfig | None = astap.SolverConfig()
    scratch: Path | None = None
    converters: convert.Converters = convert.Converters()
    sample_every: int = 100
    max_samples: int = 50

    def read_options(self) -> ReadOptions:
        return ReadOptions(scratch=self.scratch, converters=self.converters, sample_every=self.sample_every,
                           max_samples=self.max_samples)


def base_row(file_id: str, name: str, *, entry: str | None = None, group: str | None = None,
             part: str | None = None, sha256: str | None = None) -> dict[str, Any]:
    return {
        "schemaVersion": schema.schema_version(), "fileId": file_id, "entry": entry, "part": part, "index": None,
        "name": name, "group": group, "status": "analyzed", "reason": None, "frameType": None, "typeMethod": None,
        "sha256": sha256, "format": None, "conversion": None, "image": None, "science": None, "bias": None,
        "dark": None, "flat": None, "headerHints": None, "color": None, "channels": None, "stack": None,
        "video": None, "quality": None, "flags": [],
    }


def not_analyzed(row: dict[str, Any], code: str, message: str) -> dict[str, Any]:
    row = dict(row, status="skipped" if code in SKIP_CODES else "failed", reason={"code": code, "message": message})
    schema.validate(row, "row")
    return row


def _plane(frame: Frame) -> np.ndarray:
    """The 2-D data for calibration statistics: the image or mosaic, or the green plane of an RGB frame."""
    return frame.pixels[1] if frame.color == "rgb" else frame.pixels


def analyze_frame(frame: Frame, row: dict[str, Any], *, category: str | None, type_path: str, context: Context,
                  master: bool = False, solve: bool = True, single_frame: bool = False) -> dict[str, Any]:
    """Fills ROW (from base_row) with the frame's measurements. MASTER: the uploader's flag; SOLVE: run the plate
    solver on a science frame; SINGLE_FRAME: a video frame (never a master or a stack)."""
    row = dict(row, part=frame.part, index=frame.index, format=frame.format, conversion=frame.conversion)
    color.detect(frame)
    measured, binning, measured_on = color.measurement_image(frame)
    hints = header_hints(frame.header)
    row["headerHints"] = hints
    row["image"] = stats.image_stats(frame.pixels, frame.sample_type, frame.saturation)
    row["color"] = color.info(frame, measured_on)
    field = None
    if category is None or category == "science":
        science, field = stats.science_stats(measured, frame.saturation)
    kind, method = detect.decide_type(category=category, path=type_path, pixels=measured,
                                      saturation=frame.saturation, image_type=hints["imageType"], field=field)
    row["frameType"], row["typeMethod"] = kind, method
    plane = _plane(frame)
    row["stack"] = None if single_frame else stack.detect(
        frame_type=kind, master_flag=master, header=frame.header, pixels=plane, sample_type=frame.sample_type,
        saturation=frame.saturation)
    flags: list[str] = []
    if kind == "science":
        if field is None:
            science, field = stats.science_stats(measured, frame.saturation)
        binned_fwhm = science["fwhmPx"]
        science["fwhmPx"] = color.to_sensor_fwhm(binned_fwhm, binning)
        if science["hfrPx"] is not None and binning != 1:
            # The same correction as the FWHM's (the 2×2 block's own spread), so HFR stays FWHM/2 for a Gaussian.
            ratio = science["fwhmPx"] / (binned_fwhm * binning) if binned_fwhm and science["fwhmPx"] else 1.0
            science["hfrPx"] *= binning * ratio
        v = stats.finite(frame.pixels)
        science["saturatedFraction"] = float(np.count_nonzero(v >= frame.saturation) / v.size)
        header_center = header_wcs_center(frame.header, frame.width, frame.height) if hints["wcs"] else None
        science["solve"] = (_solve(measured, binning, context, header_center) if solve
                            else astap.not_solved("solver-missing", "Plate solving is not available."))
        _finish_science(science, binning, context)
        if astap.header_wcs_disagrees(science["solve"], header_center):
            flags.append("header-wcs-mismatch")
        row["science"] = science
    elif kind == "bias":
        row["bias"] = stats.bias_stats(plane, master=row["stack"] is not None)
    elif kind in ("dark", "dark-flat"):
        row["dark"] = stats.dark_stats(plane)
    elif kind == "flat":
        row["flat"] = stats.flat_stats(plane, frame.saturation)
    if kind in CALIBRATION and frame.color != "mono":
        row["channels"] = color.channel_stats(frame)
    hinted = image_type_hint(hints["imageType"])
    if hinted and kind and hinted != kind:
        flags.append("image-type-mismatch")
    row["flags"] = flags
    schema.validate(row, "row")
    return row


def _finish_science(science: dict, binning: int, context: Context) -> None:
    """Solve scale in sensor pixels (the solver saw the binned image), and the FWHM in arcseconds."""
    solve = science["solve"]
    if solve["scaleArcsecPerPx"] is not None and binning != 1:
        solve["scaleArcsecPerPx"] /= binning
    scale = solve["scaleArcsecPerPx"] or context.scale_arcsec
    science["fwhmArcsec"] = science["fwhmPx"] * scale if science["fwhmPx"] is not None and scale else None


def _solve(pixels: np.ndarray, binning: int, context: Context, header_center: tuple[float, float] | None) -> dict:
    scale = context.scale_arcsec * binning if context.scale_arcsec else context.scale_arcsec
    hints = astap.build_hints(target=context.target, header_center=header_center, scale_arcsec=scale,
                              height_px=pixels.shape[0])
    if isinstance(hints, dict):
        return hints
    if context.solver is None:
        return astap.not_solved("solver-missing", "Plate solving is not available.", hints.source)
    return astap.solve(pixels, hints, config=context.solver, target=context.target, scratch=context.scratch)


# ------------------------------------------------------------------------------------------ videos


def merge_medians(values: list[Any]) -> Any:
    """The element-wise median of same-shaped rows' sections: numbers → median (whole numbers stay whole), dicts and
    lists of dicts → recursively, anything else → the first value. None values are left out of a median."""
    present = [v for v in values if v is not None]
    if not present:
        return None
    first = present[0]
    if isinstance(first, bool) or isinstance(first, str):
        return first
    if isinstance(first, (int, float)):
        nums = [v for v in present if isinstance(v, (int, float)) and not isinstance(v, bool)]
        m = statistics.median(nums)
        return int(round(m)) if all(isinstance(v, int) for v in nums) else float(m)
    if isinstance(first, dict):
        dicts = [v for v in present if isinstance(v, dict)]
        return {k: merge_medians([d.get(k) for d in dicts]) for k in first}
    if isinstance(first, list) and first and all(isinstance(x, dict) for x in first):
        lists = [v for v in present if isinstance(v, list) and len(v) == len(first)]
        return [merge_medians([lst[i] for lst in lists]) for i in range(len(first))]
    return first


def analyze_video(video: Video, row: dict[str, Any], *, category: str | None, type_path: str, context: Context,
                  ) -> dict[str, Any]:
    """One row for a video: each sampled frame measured, type decided on the first, medians reported; a science
    video is solved once, on its sampled frame with the most stars."""
    rows: list[dict[str, Any]] = []
    kind, method = category, None
    best: tuple[int, Frame] | None = None
    for frame in video.samples():
        r = analyze_frame(frame, row, category=kind, type_path=type_path, context=context, solve=False,
                          single_frame=True)
        if method is None:
            kind, method = r["frameType"], r["typeMethod"]
        rows.append(r)
        if r["science"] is not None and (best is None or r["science"]["starCount"] > best[0]):
            best = (r["science"]["starCount"], frame)
    if not rows:
        raise ReadFailure("empty", "The video holds no frame.")
    info = video.info()
    out = dict(rows[0], typeMethod=method, part=None, index=None)
    for section in ("image", "science", "bias", "dark", "flat", "channels"):
        out[section] = merge_medians([r[section] for r in rows])
    out["flags"] = sorted({f for r in rows for f in r["flags"]})
    if out["science"] is not None and best is not None:
        frame = best[1]
        measured, binning, _ = color.measurement_image(frame)
        out["science"]["solve"] = _solve(measured, binning, context, None)
        _finish_science(out["science"], binning, context)
    out["video"] = {
        "frames": info.frames, "framesFromHeader": info.frames_from_header, "sampleEvery": video.sample_every,
        "sampledFrames": len(rows), "timestamps": info.timestamps, "timeSource": info.time_source,
        "frameRateFromTimestamps": info.frame_rate_from_timestamps, "frameRateFromHeader": info.frame_rate_from_header,
        "durationSeconds": info.duration_seconds, "statusChannel": info.status_channel,
        "gpsFixFrames": info.gps_fix_frames,
    }
    schema.validate(out, "row")
    return out


# ------------------------------------------------------------------------------------------ files


def analyze_file(path: Path, *, file_id: str, name: str, context: Context, group: str | None = None,
                 category: str | None = None, entry: str | None = None, sha256: str | None = None,
                 master: bool = False) -> list[dict]:
    """The rows for one file on disk (frames mode, or an extracted zip entry with ENTRY set). MASTER: the
    observer marked the file's group as masters in the uploader (calibration categories only)."""
    if category is not None and category not in CATEGORIES:
        raise ValueError(f"unknown category {category!r}")
    row = base_row(file_id, name, entry=entry, group=group, sha256=sha256)
    type_path = entry or name
    rows: list[dict] = []
    options = context.read_options()
    try:
        reader = reader_for(name)
        if hasattr(reader, "video"):
            rows.append(analyze_video(reader.video(path, options), row, category=category, type_path=type_path,
                                      context=context))
        else:
            for frame in reader.frames(path, options):
                try:
                    rows.append(analyze_frame(frame, row, category=category, type_path=type_path, context=context,
                                              master=master))
                except ReadFailure as failure:
                    rows.append(not_analyzed(dict(row, part=frame.part, index=frame.index), failure.code,
                                             failure.message))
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
    for _, rows in zip_units(fp, size, file_id=file_id, context=context, scratch=scratch):
        yield from rows


def zip_units(fp: BinaryIO, size: int, *, file_id: str, context: Context, scratch: Path | None = None,
              skip: Callable[[int], bool] = lambda unit: False) -> Iterator[tuple[int, list[dict]]]:
    """(unit, rows) for a zip, one unit per file entry: unit 0 is the archive itself (a row only when it cannot be
    opened), entry N of the zip's directory is unit N + 1. Units for which SKIP(unit) is true are not extracted
    (a retried task resumes after the entries it already wrote, design §8)."""
    try:
        zf = zipstream.open_zip(fp, size)
    except ReadFailure as failure:
        if not skip(0):
            yield 0, [not_analyzed(base_row(file_id, "archive.zip"), failure.code, failure.message)]
        return
    with zf, tempfile.TemporaryDirectory(prefix="zip-", dir=scratch or context.scratch) as tmp:
        for entry in zipstream.entries(zf):
            unit = entry.index + 1
            if skip(unit):
                continue
            row = base_row(file_id, entry.name, entry=entry.path, group=entry.folder)
            if entry.skip:
                yield unit, [not_analyzed(row, *entry.skip)]
                continue
            # The stored path is never used on the file system; the reader is chosen by the entry's name.
            dest = Path(tmp) / f"entry-{entry.index}"
            try:
                digest = zipstream.extract(zf, entry, dest)
            except ReadFailure as failure:
                yield unit, [not_analyzed(row, failure.code, failure.message)]
                continue
            try:
                yield unit, analyze_file(dest, file_id=file_id, name=entry.name, context=context,
                                         group=entry.folder, entry=entry.path, sha256=digest)
            finally:
                dest.unlink(missing_ok=True)
