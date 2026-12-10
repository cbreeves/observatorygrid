# SPDX-License-Identifier: Apache-2.0
"""The `photometry` task (docs/design/photometry.md §2 decision 1, §3, §4; T-104): the third state of a response's
execution, after the analysis and before the archive, for the science cases that need a light curve (the response's
`photometryCase`: `transit`, `variable`, or a Custom request's `photometry` flag, set by the API at submit).

1. The response must be `analyzed` with a `photometryCase`; anything else ends with nothing to do. A response whose
   photometry already finished for this analysis run is left alone (a retried task). The task sets
   `photometryStatus = running` and `photometryRun` (the analysis run it belongs to).
2. Series: the single (not stacked) science frames and the timed SER/ADV videos, by target, filter, size and colour
   layout. Each frame's time is header-derived and labelled (frame_analysis.times).
3. Per series: the reference frame (most stars, smallest FWHM, no quality flag) is calibrated in memory
   (frame_analysis.calibration; calibrated frames are never stored), reduced to the photometry image and
   plate-solved with ASTAP to place the target and the catalogue comparison stars; then every frame is fetched,
   calibrated and measured (frame_analysis.photometry). Progress is set on the response as frames are measured.
4. Rows `PHOT#<responseId>#<series>#<n>` (one per frame, in time order; `run` on each), written per series as it
   completes, and the summary on the response with `photometryStatus = done` (or `failed` with a reason when no
   series could be measured; `none` when there was nothing to measure).

Comparison stars come from RequestsTable's `COMP#<targetIndex>` items under the request (T-102): only `ok` items whose
`target` matches one of the response's targets exactly are used (as `usableComparisons` in
api/src/lib/comparison-stars.ts); otherwise the photometry is differential only.

Logs hold counts and error class names only (frame-analysis.md §6): never a key, a name, a header value, a
coordinate or the site.
"""
from __future__ import annotations

import json
import math
import tempfile
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Protocol

import numpy as np

from . import astap, photometry, quality, times
from .readers import Frame, ReadFailure, ReadOptions, read_frames, reader_for

#: The response's photometry summary and rows carry this version; a change to their shape bumps it.
PHOTOMETRY_SCHEMA_VERSION = 1
PHOTOMETRY_CASES = ("transit", "variable", "custom")
#: Video frames measured per file at most (evenly spaced).
MAX_VIDEO_FRAMES = 2000
#: The response's progress is updated every this many frames.
PROGRESS_EVERY = 10
EXIT_INTERRUPTED = 3

#: The row's fields, in the CSV's column order (shared/photometry/results.ts PHOTOMETRY_ROW_FIELDS: the same list,
#: checked by shared/test/photometry-results.test.ts).
PHOT_ROW_FIELDS = (
    "series", "n", "fileId", "name", "entry", "part", "index", "videoFrame", "utc", "jdUtc", "bjdTdb",
    "timeSource", "exposureSeconds", "airmass", "used", "excluded", "relativeFlux", "relativeFluxErr",
    "diffMag", "diffMagErr", "mag", "magErr", "targetFlux", "targetFluxErr", "ensembleFlux", "ensembleFluxErr",
    "checkRelativeFlux", "checkMag", "fwhmPx", "apertureRadiusPx", "backgroundAdu", "backgroundNoiseAdu",
    "skyLimited", "targetPeakAdu", "saturationAdu", "x", "y", "matchedStars", "gainEPerAdu", "errorModel",
    "calibration",
)


class Interrupted(Exception):
    """A SIGTERM arrived; the run stopped between frames."""


class Store(Protocol):
    def response(self) -> dict[str, Any] | None: ...
    def files(self) -> list[dict[str, Any]]: ...
    def rows(self) -> list[dict[str, Any]]: ...
    def comparisons(self) -> list[dict[str, Any]]: ...
    def photometry_begin(self, run: int) -> bool: ...
    def photometry_progress(self, run: int, progress: dict[str, int]) -> bool: ...
    def put_photometry_rows(self, run: int, series: int, rows: list[dict[str, Any]]) -> None: ...
    def photometry_finish(self, run: int, status: str, summary: dict[str, Any]) -> bool: ...


# ------------------------------------------------------------------------------------------ planning


@dataclass
class Item:
    """One frame to measure: its analysis row, and for a video its frame number and timestamp."""
    row: dict[str, Any]
    time: times.FrameTime | None
    video_frame: int | None = None


@dataclass
class SeriesPlan:
    index: int
    target_index: int
    target: dict[str, Any]
    filter: str | None
    layout: str
    pattern: str | None
    items: list[Item] = field(default_factory=list)


def _norm(name: str) -> str:
    return "".join(ch for ch in name.casefold() if ch.isalnum())


def target_index(group: str | None, targets: list[dict[str, Any]]) -> int | None:
    """The response target a frame's group names (its first part, compared without case, spaces or punctuation);
    with one target, that one (as task.target_for)."""
    usable = [i for i, t in enumerate(targets) if isinstance(t, dict) and isinstance(t.get("raDeg"), (int, float))
              and isinstance(t.get("decDeg"), (int, float))]
    if group:
        wanted = _norm(group.split("/")[0])
        for i in usable:
            if wanted and _norm(str(targets[i].get("name", ""))) == wanted:
                return i
    return usable[0] if len(usable) == 1 else None


def _is_single_science(row: dict[str, Any]) -> bool:
    return (row.get("status") == "analyzed" and row.get("frameType") == "science" and row.get("stack") is None
            and row.get("video") is None and row.get("image") is not None)


def _is_timed_video(row: dict[str, Any]) -> bool:
    v = row.get("video")
    return (row.get("status") == "analyzed" and row.get("frameType") == "science" and isinstance(v, dict)
            and v.get("timestamps") in ("present", "partial") and row.get("format") in ("ser", "adv"))


def plan_series(rows: list[dict[str, Any]], targets: list[dict[str, Any]]) -> list[SeriesPlan]:
    """The series to measure (videos are expanded into their frames later, when their times are read)."""
    groups: dict[tuple, SeriesPlan] = {}
    for row in rows:
        if not (_is_single_science(row) or _is_timed_video(row)):
            continue
        ti = target_index(row.get("group"), targets)
        if ti is None:
            continue
        filt = quality.filter_of(row)
        color = row.get("color") or {}
        layout = color.get("layout") or "mono"
        size = (row["image"]["width"], row["image"]["height"])
        key = (ti, _norm(filt or ""), size, layout)
        if key not in groups:
            groups[key] = SeriesPlan(0, ti, targets[ti], filt, layout, color.get("pattern"))
        hints = row.get("headerHints") or {}
        t = None if row.get("video") else times.frame_time(hints.get("dateObs"), hints.get("exposureSeconds"))
        groups[key].items.append(Item(row, t))
    out = sorted(groups.values(), key=lambda s: (s.target_index, _norm(s.filter or ""), s.layout,
                                                  -len(s.items)))
    for i, s in enumerate(out):
        s.index = i
    return out


def usable_comparisons(items: list[dict[str, Any]], target: dict[str, Any]) -> dict[str, Any] | None:
    """The `ok` comparison item whose position is this target's (api/src/lib/comparison-stars.ts)."""
    for item in items:
        t = item.get("target") or {}
        if (item.get("state") == "ok" and item.get("source") == "aavso-vsp"
                and t.get("raDeg") == target.get("raDeg") and t.get("decDeg") == target.get("decDeg")
                and isinstance(item.get("stars"), list)):
            return item
    return None


# ------------------------------------------------------------------------------------------ frames


class Frames:
    """Fetches a row's image from S3 (frames mode: the file; zip mode: the entry through ranged reads), keeping the
    last file on the scratch disk so the images of one file are read once."""

    def __init__(self, s3: Any, bucket: str, files: dict[str, dict[str, Any]], scratch: Path,
                 download: Callable[[str, Path], str | None]):
        self.s3, self.bucket, self.files, self.scratch, self.download = s3, bucket, files, scratch, download
        self._cached: tuple[tuple[str, str | None], Path] | None = None
        self._zips: dict[str, Any] = {}

    def path(self, row: dict[str, Any]) -> Path:
        key = (str(row["fileId"]), row.get("entry"))
        if self._cached and self._cached[0] == key:
            return self._cached[1]
        self.clear()
        f = self.files.get(key[0])
        if f is None:
            raise ReadFailure("unreadable", "The file is no longer stored.")
        dest = Path(tempfile.mkdtemp(prefix="phot-", dir=self.scratch)) / "data"
        if key[1] is None:
            if self.download(str(f["s3Key"]), dest) is None:
                raise ReadFailure("unreadable", "The file could not be read from storage.")
        else:
            from . import zipstream

            zf = self._zips.get(key[0])
            if zf is None:
                reader = zipstream.S3RangeReader(self.s3, self.bucket, str(f["s3Key"]), size=int(f.get("bytes", 0)))
                zf = zipstream.open_zip(reader, reader.size)
                self._zips[key[0]] = zf
            entry = next((e for e in zipstream.entries(zf) if e.path == key[1]), None)
            if entry is None:
                raise ReadFailure("unreadable", "The zip entry is missing.")
            zipstream.extract(zf, entry, dest)
        self._cached = (key, dest)
        return dest

    def clear(self) -> None:
        if self._cached:
            p = self._cached[1]
            p.unlink(missing_ok=True)
            try:
                p.parent.rmdir()
            except OSError:
                pass
            self._cached = None

    def close(self) -> None:
        self.clear()
        for zf in self._zips.values():
            zf.close()
        self._zips.clear()

    def name(self, row: dict[str, Any]) -> str:
        return str(row.get("name") or "")

    def frame(self, row: dict[str, Any]) -> Frame:
        """The row's image (a single frame; a multi-image file's image at the row's index)."""
        path = self.path(row)
        want = row.get("index")
        for frame in read_frames(path, self.name(row), ReadOptions(scratch=self.scratch)):
            if frame.index == want:
                return frame
        raise ReadFailure("unreadable", "The image is no longer in the file.")

    def video(self, row: dict[str, Any]) -> tuple[Any, np.ndarray]:
        """(the video reader sampling at most MAX_VIDEO_FRAMES evenly, each frame's Unix time)."""
        path = self.path(row)
        frames = int((row.get("video") or {}).get("frames") or 0)
        step = max(1, -(-frames // MAX_VIDEO_FRAMES))
        video = reader_for(self.name(row)).video(path, ReadOptions(scratch=self.scratch, sample_every=step,
                                                                    max_samples=MAX_VIDEO_FRAMES))
        return video, video.frame_times()


# ------------------------------------------------------------------------------------------ the run


def _header_gain(header: dict[str, Any]) -> float | None:
    for key in ("EGAIN", "GAIN"):
        v = header.get(key)
        if isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) and v > 0:
            # GAIN is often a camera setting rather than e⁻/ADU; only values in a plausible range are taken.
            if key == "EGAIN" or 0.05 <= v <= 20:
                return float(v)
    return None


@dataclass
class Prepared:
    image: np.ndarray
    peaks: np.ndarray
    combined: int
    measured_on: str
    saturation: float
    header_gain: float | None
    bias_removed: bool
    calibration: dict[str, Any]


def _r(x: float | None, digits: int = 6) -> float | None:
    if x is None or not isinstance(x, (int, float)) or not math.isfinite(x):
        return None
    return float(round(x, digits))


def _sig(x: float | None, sig: int = 7) -> float | None:
    if x is None or not math.isfinite(x):
        return None
    return float(f"{x:.{sig}g}")


@dataclass
class PhotometryRun:
    store: Store
    s3: Any
    bucket: str
    scratch: Path
    download: Callable[[str, Path], str | None]
    solver: astap.SolverConfig | None = astap.SolverConfig()
    stopping: Callable[[], bool] = lambda: False
    log: Callable[[dict[str, Any]], None] = lambda event: print(json.dumps(event), flush=True)
    #: astap.solve_wcs; the tests give a stand-in (ASTAP itself is the container smoke test's).
    solve_wcs: Callable[..., tuple[dict, Any]] = astap.solve_wcs

    def run(self) -> int:
        response = self.store.response()
        status = response.get("status") if response else None
        case = response.get("photometryCase") if response else None
        if status != "analyzed" or case not in PHOTOMETRY_CASES:
            self.log({"event": "photometry", "outcome": "nothing-to-do", "status": status,
                      "case": case if case in PHOTOMETRY_CASES else None})
            return 0
        assert response is not None
        run = int(response.get("analysisRuns") or 1)
        if response.get("photometryRun") == run and response.get("photometryStatus") in ("done", "failed", "none"):
            self.log({"event": "photometry", "outcome": "nothing-to-do", "status": "finished"})
            return 0
        if not self.store.photometry_begin(run):
            self.log({"event": "photometry", "outcome": "nothing-to-do", "status": "changed"})
            return 0
        rows = quality.apply(self.store.rows())
        targets = [t for t in (response.get("analysisTargets") or []) if isinstance(t, dict)]
        plans = plan_series(rows, targets)
        files = {str(f["id"]): f for f in self.store.files()}
        comparisons = self.store.comparisons() if plans else []
        frames = Frames(self.s3, self.bucket, files, self.scratch, self.download)
        site = times.Site.of(response.get("siteRegion"))
        series_out: list[dict[str, Any]] = []
        total = sum(len(p.items) for p in plans)
        progress = {"series": len(plans), "seriesDone": 0, "frames": total, "framesDone": 0}
        try:
            from .calibration import Calibrator

            calibrator = Calibrator(rows, frames.frame, scratch=self.scratch)
            for p in plans:
                summary, out_rows = self._series(p, frames, calibrator, comparisons, site, run, progress)
                self.store.put_photometry_rows(run, p.index, out_rows)
                series_out.append(summary)
                progress["seriesDone"] += 1
                if not self.store.photometry_progress(run, progress):
                    self.log({"event": "photometry", "outcome": "stopped", "status": "changed"})
                    return 0
        except Interrupted:
            self.log({"event": "photometry", "outcome": "interrupted", **progress})
            return EXIT_INTERRUPTED
        finally:
            frames.close()
        measured = [s for s in series_out if s["ok"]]
        state = "none" if not plans else ("done" if measured else "failed")
        summary = {
            "schemaVersion": PHOTOMETRY_SCHEMA_VERSION, "run": run, "case": case, "status": state,
            "series": series_out,
            "comparisonSources": sorted({"aavso-vsp" for s in measured if s["standardized"]}),
            "site": "rounded-1deg" if site else "geocentre",
            "message": None if measured or not plans else "No series could be measured.",
        }
        if not plans:
            summary["message"] = "There were no timed science frames of a request target to measure."
        finished = self.store.photometry_finish(run, state, summary)
        self.log({"event": "photometry", "outcome": state if finished else "status-changed",
                  "series": len(plans), "measured": len(measured), "frames": total})
        return 0

    # -- one series

    def _prepare(self, frame: Frame, row: dict[str, Any], calibrator: Any) -> Prepared:
        if row.get("video") is None:
            pixels, record = calibrator.calibrate(row, frame)
        else:
            from .calibration import empty_record

            pixels, record = frame.pixels.astype(np.float32), empty_record(frame.color)
            record["missing"] = ["bias", "dark", "flat"]
            record["notes"] = ["Video frames are not calibrated."]
        image, combined, measured_on = photometry.photometry_image(pixels, frame.color, frame.cfa_pattern)
        peaks = photometry.peak_image(frame.pixels, frame.color, frame.cfa_pattern)
        bias_removed = bool(record["bias"].get("applied") or record["bias"].get("includedInDark")
                            or record["dark"].get("applied"))
        cal = {"bias": bool(record["bias"].get("applied") or record["bias"].get("includedInDark")),
               "dark": bool(record["dark"].get("applied")), "flat": bool(record["flat"].get("applied")),
               "complete": bool(record.get("complete")), "missing": list(record.get("missing") or [])}
        return Prepared(image, peaks, combined, measured_on, frame.saturation, _header_gain(dict(frame.header)),
                        bias_removed, cal)

    def _expand_videos(self, p: SeriesPlan, frames: Frames) -> list[tuple[Item, Frame | None]]:
        """(item, frame) pairs: single frames are loaded later (None); video frames are read here, one video at a
        time, and only their timestamped frames kept."""
        out: list[tuple[Item, Frame | None]] = []
        for item in p.items:
            if item.row.get("video") is None:
                out.append((item, None))
                continue
            source = "ser-trailer" if item.row.get("format") == "ser" else "adv-utc"
            try:
                video, unix = frames.video(item.row)
                for frame in video.samples():
                    n = frame.video_frame
                    t = times.video_time(float(unix[n]), source) if n is not None and n < unix.size else None
                    out.append((Item(item.row, t, n), frame))
                    if self.stopping():
                        raise Interrupted
            except ReadFailure:
                out.append((Item(item.row, None), None))
        return out

    def _series(self, p: SeriesPlan, frames: Frames, calibrator: Any, comparisons: list[dict[str, Any]],
                site: times.Site | None, run: int, progress: dict[str, int]) -> tuple[dict[str, Any],
                                                                                     list[dict[str, Any]]]:
        pairs = self._expand_videos(p, frames)
        if len(pairs) != len(p.items):
            progress["frames"] += len(pairs) - len(p.items)
        pairs.sort(key=lambda it: (it[0].time is None, it[0].time.utc if it[0].time else 0,
                                   str(it[0].row.get("fileId")), it[0].row.get("index") or 0,
                                   it[0].video_frame or 0))
        items = [it for it, _ in pairs]
        loaded: list[Frame | None] = [f for _, f in pairs]
        n = len(items)
        flags = [[f for f in it.row.get("flags", []) if f in photometry.QUALITY_EXCLUSIONS] for it in items]
        for i, it in enumerate(items):
            if it.time is None:
                flags[i].append("no-time")
        target = p.target
        base = {"index": p.index, "targetIndex": p.target_index, "target": {
            "name": str(target.get("name", "")), "raDeg": target.get("raDeg"), "decDeg": target.get("decDeg")},
            "filter": p.filter, "layout": p.layout, "frames": n}
        band, aavso_filter = photometry.band_for(p.filter, p.layout)
        comp_item = usable_comparisons(comparisons, target)

        # The reference: an unflagged timed frame with the most stars, then the smallest FWHM.
        def score(i: int) -> tuple:
            sci = items[i].row.get("science") or {}
            return (-(sci.get("starCount") or 0), sci.get("fwhmPx") or 1e9, i)

        candidates = sorted((i for i in range(n) if not flags[i]), key=score)
        ref = None
        ref_index = None
        failure: tuple[str, str] | None = None
        wcs = None
        measured_on = None
        for i in candidates[:3]:
            try:
                prep = self._load(items[i], loaded[i], frames, calibrator)
            except ReadFailure:
                failure = ("unreadable", "The reference frame could not be read.")
                continue
            measured_on = prep.measured_on
            wcs, failure = self._solve(prep, items[i].row, target, p.layout)
            if wcs is None:
                continue
            tx, ty = (float(v) for v in wcs.all_world2pix([[target["raDeg"], target["decDeg"]]], 0)[0])
            catalog = self._catalog(comp_item, wcs) if comp_item else []
            try:
                ref = photometry.build_reference(prep.image, prep.peaks, prep.saturation, (tx, ty), catalog)
            except photometry.NoReference as err:
                failure = (err.code, err.message)
                continue
            ref_index = i
            break
        if ref is None:
            failure = failure or ("no-reference", "No frame could serve as the reference.")
            summary = {**base, "ok": False, "reason": failure[0], "message": failure[1], "measuredOn": measured_on,
                       "standardized": False, "band": None, "aavsoFilter": None, "used": 0, "excluded": {},
                       "ensemble": [], "check": None}
            rows = self._rows(p, items, [photometry.FrameMeasure(False, "not-measured")] * n,
                              photometry.SeriesResult(ok=False, used=[False] * n,
                                                      excluded=[sorted(set(f), key=photometry._exclusion_order)
                                                                or ["not-measured"] for f in flags]),
                              site, run, [None] * n)
            progress["framesDone"] += n
            return summary, rows
        measures: list[photometry.FrameMeasure] = []
        cals: list[dict[str, Any] | None] = []
        for i, it in enumerate(items):
            if self.stopping():
                raise Interrupted
            if it.time is None:
                measures.append(photometry.FrameMeasure(False, "no-time"))
                cals.append(None)
            else:
                try:
                    prep = self._load(it, loaded[i], frames, calibrator)
                    measures.append(photometry.measure_frame(
                        prep.image, prep.peaks, prep.saturation, ref, header_gain=prep.header_gain,
                        combined=prep.combined, bias_removed=prep.bias_removed, is_reference=(i == ref_index)))
                    cals.append(prep.calibration)
                except ReadFailure:
                    measures.append(photometry.FrameMeasure(False, "unreadable"))
                    cals.append(None)
            loaded[i] = None  # video frames: free as we go
            progress["framesDone"] += 1
            if progress["framesDone"] % PROGRESS_EVERY == 0:
                self.store.photometry_progress(run, progress)
        flags = [[f for f in fl if f != "no-time"] for fl in flags]  # the measure says it
        result = photometry.solve_series(measures, flags, ref, band if comp_item else None)
        rows = self._rows(p, items, measures, result, site, run, cals)
        summary = self._summary(base, p, items, measures, result, ref, wcs, measured_on, band, aavso_filter,
                                comp_item, rows)
        return summary, rows

    def _load(self, item: Item, frame: Frame | None, frames: Frames, calibrator: Any) -> Prepared:
        if frame is None:
            if item.row.get("video") is not None:
                raise ReadFailure("unreadable", "The video frame could not be read.")
            frame = frames.frame(item.row)
        return self._prepare(frame, item.row, calibrator)

    def _solve(self, prep: Prepared, row: dict[str, Any], target: dict[str, Any], layout: str
               ) -> tuple[Any, tuple[str, str] | None]:
        """The reference's WCS in photometry-image pixels, or (None, why)."""
        scale = ((row.get("science") or {}).get("solve") or {}).get("scaleArcsecPerPx")
        if scale is None:
            return None, ("not-solved", "The reference frame has no plate solution to start from.")
        binning = 1 if prep.measured_on in ("image", "green-plane") else 2
        hints = astap.build_hints(target=(float(target["raDeg"]), float(target["decDeg"])), header_center=None,
                                  scale_arcsec=float(scale) * binning, height_px=prep.image.shape[0])
        if isinstance(hints, dict):
            return None, ("not-solved", "The reference frame could not be plate-solved.")
        if self.solver is None:
            return None, ("not-solved", "Plate solving is not available.")
        _, wcs = self.solve_wcs(prep.image, hints, config=self.solver, scratch=self.scratch)
        if wcs is None:
            return None, ("not-solved", "The reference frame could not be plate-solved.")
        return wcs, None

    @staticmethod
    def _catalog(item: dict[str, Any], wcs: Any) -> list[tuple[float, float, dict[str, Any]]]:
        out = []
        stars = [s for s in item.get("stars", []) if isinstance(s, dict)
                 and isinstance(s.get("raDeg"), (int, float)) and isinstance(s.get("decDeg"), (int, float))]
        if not stars:
            return out
        xy = wcs.all_world2pix([[s["raDeg"], s["decDeg"]] for s in stars], 0)
        for s, (x, y) in zip(stars, xy):
            if math.isfinite(x) and math.isfinite(y):
                out.append((float(x), float(y), {
                    "source": "aavso-vsp", "auid": str(s.get("auid", ""))[:32], "label": str(s.get("label", ""))[:32],
                    "raDeg": float(s["raDeg"]), "decDeg": float(s["decDeg"]),
                    "bands": [b for b in s.get("bands", []) if isinstance(b, dict)][:12],
                    "chartId": str(item.get("chartId", ""))[:32] or None}))
        return out

    def _rows(self, p: SeriesPlan, items: list[Item], measures: list[photometry.FrameMeasure],
              result: photometry.SeriesResult, site: times.Site | None, run: int,
              cals: list[dict[str, Any] | None]) -> list[dict[str, Any]]:
        timed = [i for i, it in enumerate(items) if it.time is not None]
        bjd, airmass = times.barycentric([items[i].time.utc for i in timed],  # type: ignore[union-attr]
                                         float(p.target["raDeg"]), float(p.target["decDeg"]), site)
        bjd_of = dict(zip(timed, bjd))
        air_of = dict(zip(timed, airmass))
        k = result.radius_index
        out = []
        for i, it in enumerate(items):
            m = measures[i]
            row = it.row

            def pick(name: str) -> Any:
                values = getattr(result, name)
                return values[i] if i < len(values) else None

            te = pick("target_err")
            tf = pick("target_flux")
            sky_var = None
            if m.ok and k is not None and m.var.size and tf is not None and te is not None:
                sky_var = te ** 2 - max(tf, 0.0) / m.gain
            radius = (photometry.RADIUS_FACTORS[k] * m.fwhm) if (m.ok and k is not None and m.fwhm) else None
            r = {
                "series": p.index, "n": i, "fileId": str(row["fileId"]), "name": row.get("name"),
                "entry": row.get("entry"), "part": row.get("part"), "index": row.get("index"),
                "videoFrame": it.video_frame,
                "utc": times.iso(it.time.utc) if it.time else None,
                "jdUtc": _r(times.jd_utc(it.time.utc), 8) if it.time else None,
                "bjdTdb": _r(bjd_of.get(i), 8), "timeSource": it.time.source if it.time else None,
                "exposureSeconds": it.time.exposure_s if it.time else None, "airmass": _r(air_of.get(i), 4),
                "used": bool(result.used[i]) if i < len(result.used) else False,
                "excluded": list(result.excluded[i]) if i < len(result.excluded) else [],
                "relativeFlux": _r(pick("rel"), 7), "relativeFluxErr": _r(pick("rel_err"), 7),
                "diffMag": _r(pick("diff_mag"), 5), "diffMagErr": _r(pick("diff_mag_err"), 5),
                "mag": _r(pick("mag"), 4), "magErr": _r(pick("mag_err"), 4),
                "targetFlux": _sig(tf), "targetFluxErr": _sig(te),
                "ensembleFlux": _sig(pick("ensemble_flux")), "ensembleFluxErr": _sig(pick("ensemble_err")),
                "checkRelativeFlux": _r(pick("check_rel"), 7), "checkMag": _r(pick("check_mag"), 4),
                "fwhmPx": _r(m.fwhm, 3) if m.ok else None, "apertureRadiusPx": _r(radius, 3),
                "backgroundAdu": _r(m.background, 3) if m.ok else None,
                "backgroundNoiseAdu": _r(m.background_noise, 3) if m.ok else None,
                "skyLimited": (bool(sky_var > max(tf or 0.0, 0.0) / m.gain) if sky_var is not None else None),
                "targetPeakAdu": _r(pick("target_peak"), 1), "saturationAdu": _r(m.saturation, 1) if m.ok else None,
                "x": _r(m.target_xy[0], 3) if m.ok and m.target_xy else None,
                "y": _r(m.target_xy[1], 3) if m.ok and m.target_xy else None,
                "matchedStars": m.matched if m.ok else None,
                "gainEPerAdu": _r(m.gain, 4) if m.ok else None, "errorModel": m.error_model if m.ok else None,
                "calibration": cals[i] if i < len(cals) else None,
            }
            assert tuple(r) == PHOT_ROW_FIELDS
            out.append(r)
        return out

    def _summary(self, base: dict[str, Any], p: SeriesPlan, items: list[Item],
                 measures: list[photometry.FrameMeasure], result: photometry.SeriesResult,
                 ref: photometry.Reference, wcs: Any, measured_on: str | None, band: str | None,
                 aavso_filter: str | None, comp_item: dict[str, Any] | None,
                 rows: list[dict[str, Any]]) -> dict[str, Any]:
        excluded: dict[str, int] = {}
        for e in result.excluded:
            for reason in e:
                excluded[reason] = excluded.get(reason, 0) + 1
        used_times = sorted(it.time.utc for it, u in zip(items, result.used) if u and it.time)
        cadence = None
        if len(used_times) >= 2:
            steps = [(b - a).total_seconds() for a, b in zip(used_times, used_times[1:])]
            cadence = float(np.median(steps))

        def star(c: int, in_ensemble: bool) -> dict[str, Any]:
            cand = ref.candidates[c]
            ra = dec = None
            if wcs is not None:
                ra, dec = (float(v) for v in wcs.all_pix2world([[cand.x, cand.y]], 0)[0])
            cat = None
            if cand.catalog:
                m = photometry.catalog_mag(cand, result.band) if result.band else None
                cat = {"source": cand.catalog["source"], "auid": cand.catalog["auid"],
                       "label": cand.catalog["label"], "chartId": cand.catalog.get("chartId"),
                       "band": result.band if m else None, "mag": m[0] if m else None,
                       "magErr": m[1] if m else None, "bands": cand.catalog["bands"]}
            sc = result.candidate_scatter[c] if c < len(result.candidate_scatter) else None
            return {"id": f"C{c + 1}", "x": _r(cand.x, 2), "y": _r(cand.y, 2), "raDeg": _r(ra, 6),
                    "decDeg": _r(dec, 6), "referenceFlux": _sig(cand.flux), "scatter": _r(sc, 6),
                    "inEnsemble": in_ensemble, "catalog": cat}

        cal_rows = [r["calibration"] for r in rows if r["used"] and r["calibration"]]
        calibration = {
            "frames": len(cal_rows), "complete": sum(1 for c in cal_rows if c["complete"]),
            "missing": {m: sum(1 for c in cal_rows if m in c["missing"])
                        for m in ("bias", "dark", "flat", "flat-calibration")},
        }
        return {
            **base, "ok": result.ok, "reason": result.reason, "message": result.message,
            "measuredOn": measured_on, "used": sum(1 for u in result.used if u), "excluded": excluded,
            "apertureFactor": result.factor, "apertureScatter": {k: _r(v, 6) for k, v in result.scatter.items()},
            "annulusFwhm": [photometry.ANNULUS_INNER_FWHM, photometry.ANNULUS_WIDTH_FWHM],
            "rms": _r(result.rms, 6), "medianCadenceSeconds": _r(cadence, 3),
            "firstUtc": times.iso(used_times[0]) if used_times else None,
            "lastUtc": times.iso(used_times[-1]) if used_times else None,
            "timeSources": sorted({it.time.source for it in items if it.time}),
            "errorModels": sorted({m.error_model for m in measures if m.ok}),
            "calibration": calibration,
            "ensemble": [star(c, True) for c in result.ensemble],
            "check": star(result.check, result.check_in_ensemble) if result.check is not None else None,
            "standardized": result.band is not None, "band": result.band,
            "aavsoFilter": aavso_filter, "transformed": False, "zeroPointStars": len(result.zero_point_stars),
            "comparisonChartId": (comp_item or {}).get("chartId") if result.band else None,
        }
