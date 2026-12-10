# SPDX-License-Identifier: Apache-2.0
"""In-memory calibration of lights for photometry (docs/design/photometry.md decision 2), T-103.

Calibrated frames are **never stored or delivered**: `Calibrator.calibrate` returns pixels for the photometry
engine (T-104) and a record of what was applied; the masters live in memory (and their inputs in a scratch
directory while they are combined) only for the task's lifetime.

**Matching** is the calibration-completeness check's (quality.py, design §3.4): the lights are grouped by
`quality.science_groups`, and each group takes the darks `quality.match_darks` found (`matched`: the lights'
exposure; `scalable`: other exposures, with a bias), the flats `quality.match_flats` found, and the dark-flats or
bias `quality.match_flat_calibration` found for them. A bias is used when one fits the lights (size, binning,
colour layout). What completeness reports missing is what calibration leaves out, and the record says so.

**Masters**, built in this order per group (and shared between groups that use the same frames):
- **bias**: the bias frames combined.
- **dark-flat**: the dark-flats combined (bias included: subtracted from the flats as their whole offset).
- **dark**: the darks combined (bias included). With `matched` darks the master is subtracted as is. With
  `scalable` darks only the darks of the longest exposure are used (the best-measured dark current); the light's
  dark term is bias + (dark − bias) × t_light ÷ t_dark, with t_light the light's EXPTIME hint (the group's
  median when a frame has none).
- **flat**: each flat minus the master dark-flat, else the master bias, else nothing (recorded); then normalized,
  then combined, then normalized again. Normalization is **per channel**:
  each 2×2 sub-lattice of a CFA mosaic and each plane of an RGB image by its own median, so the flat corrects
  vignetting and pixel response without changing the colour balance; a mono frame by its median.

**Combination**: per pixel, iterative sigma clipping about the median (CLIP_SIGMA × 1.4826 × MAD, at most
CLIP_PASSES passes; with fewer than CLIP_MIN_FRAMES frames nothing is clipped), then the median of what is left. It
**streams within a memory budget**: each input is loaded once (through the caller's `load`), written to the
scratch directory as a float32 `.npy`, and the stack is combined in strips of rows read back through memory maps,
with strips sized so that frames × strip × WORK_COPIES stays under `memory_bytes`. At most `scratch_bytes` of inputs
are kept: beyond that, an evenly spaced subset is used (the record gives frames used and available).

**Uploaded masters** (rows with `stack.kind == "master"`, design §3.2) are used instead of building one when the
role has any (the one with the most combined frames by NCOMBINE/STACKCNT, else the first; for scalable darks the
longest exposure first). A master flat is taken as calibrated when it was made (as completeness says) and only
normalized. An uploaded master dark whose median is below DARK_CURRENT_ONLY_RATIO of the master bias's is taken as
bias-subtracted (dark current only) and the bias is added back; without a bias it is taken as including it.
Masters stored normalized (0–1, saturation 1) applied to lights in ADU (or the reverse) are rescaled by the lights'
saturation, and the record says so.

**Applying** to a light: (light − dark term, else − bias) ÷ flat. Flat pixels below FLAT_MIN (dead or unlit) give
NaN. A master whose shape is not the light's is left out with a note. The record (`Record`, below) lists for bias,
dark and flat whether it was applied, from what (built or uploaded, frames used and available) and how; `missing`
names what was not applied ("dark", "flat", "flat-calibration", and "bias" when no offset at all was removed) and
`complete` is true when nothing is.
"""
from __future__ import annotations

import math
import shutil
import tempfile
import warnings
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import numpy as np

from . import quality
from .color import sublattices
from .readers import Frame

CLIP_SIGMA = 3.0
CLIP_PASSES = 3
CLIP_MIN_FRAMES = 3
MAD_TO_SIGMA = 1.4826
WORK_COPIES = 4  # the strip, its deviations, the mask and the result: float32 copies of the stack at once
MEMORY_BYTES = 1 << 30  # 1 GiB for combining (the task has 8 GB)
SCRATCH_BYTES = 20 * (1 << 30)  # inputs kept on the 50 GiB ephemeral disk while a master is combined
FLAT_MIN = 0.05  # flat pixels below 5 % of their channel's median are unlit or dead: NaN in the light
DARK_CURRENT_ONLY_RATIO = 0.5

Row = dict[str, Any]
Loader = Callable[[Row], Frame]


def row_key(row: Row) -> tuple:
    """A row's identity: its file, zip entry and image within the file."""
    return (row["fileId"], row.get("entry"), row.get("index"), row.get("part"))


def label(row: Row) -> str:
    name = row.get("entry") or row["name"]
    return f"{name} ({row['part']})" if row.get("part") else name


def is_master(row: Row) -> bool:
    return (row.get("stack") or {}).get("kind") == "master"


def _exposure(row: Row) -> float | None:
    return (row.get("headerHints") or {}).get("exposureSeconds")


# ------------------------------------------------------------------------------------------ combination


def normalize(pixels: np.ndarray, layout: str) -> np.ndarray:
    """PIXELS divided per channel by the channel's median (module docstring); a channel without a positive median
    becomes NaN."""
    out = pixels.astype(np.float32, copy=True)
    if layout == "rgb" and out.ndim == 3:
        channels = [out[i] for i in range(out.shape[0])]
    elif layout == "cfa" and out.ndim == 2 and min(out.shape) >= 2:
        channels = sublattices(out)
    else:
        channels = [out]
    for ch in channels:  # views into OUT
        finite = ch[np.isfinite(ch)]
        median = float(np.median(finite)) if finite.size else float("nan")
        if median > 0 and math.isfinite(median):
            ch /= np.float32(median)
        else:
            ch[...] = np.nan
    return out


def clipped_median(stack: np.ndarray) -> np.ndarray:
    """STACK (frames, …) → the per-pixel median after iterative sigma clipping about the median."""
    data = stack.astype(np.float32, copy=True)
    if data.shape[0] >= CLIP_MIN_FRAMES:
        for _ in range(CLIP_PASSES):
            med = np.nanmedian(data, axis=0)
            dev = np.abs(data - med)
            sigma = np.nanmedian(dev, axis=0) * np.float32(MAD_TO_SIGMA)
            reject = dev > np.float32(CLIP_SIGMA) * sigma
            reject &= np.isfinite(data)
            # Never reject every sample of a pixel (all equal but one, MAD 0): keep the median then.
            reject &= ~(sigma == 0)
            if not reject.any():
                break
            data[reject] = np.nan
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", RuntimeWarning)  # all-NaN pixels stay NaN
        return np.nanmedian(data, axis=0).astype(np.float32)


def _subset(n: int, keep: int) -> list[int]:
    """KEEP evenly spaced indices out of N."""
    if keep >= n:
        return list(range(n))
    return sorted({int(round(i * (n - 1) / max(keep - 1, 1))) for i in range(keep)})


class Combiner:
    """Streams frames to the scratch directory and combines them in strips (module docstring)."""

    def __init__(self, scratch: Path, *, memory_bytes: int = MEMORY_BYTES):
        self.scratch = scratch
        self.memory_bytes = memory_bytes
        self.paths: list[Path] = []
        self.shape: tuple[int, ...] | None = None

    def add(self, pixels: np.ndarray) -> bool:
        """Keeps PIXELS for combining; False (and nothing kept) when its shape isn't the first frame's."""
        if self.shape is None:
            self.shape = pixels.shape
        elif pixels.shape != self.shape:
            return False
        path = self.scratch / f"{len(self.paths):05d}.npy"
        np.save(path, np.ascontiguousarray(pixels, dtype=np.float32))
        self.paths.append(path)
        return True

    def combine(self) -> np.ndarray:
        if not self.paths or self.shape is None:
            raise ValueError("nothing to combine")
        maps = [np.load(p, mmap_mode="r") for p in self.paths]
        width = self.shape[-1]
        rows = int(np.prod(self.shape[:-1]))
        flat_maps = [m.reshape(rows, width) for m in maps]
        per_row = len(maps) * width * 4 * WORK_COPIES
        strip = max(1, min(rows, self.memory_bytes // max(per_row, 1)))
        out = np.empty((rows, width), dtype=np.float32)
        for start in range(0, rows, strip):
            stop = min(rows, start + strip)
            out[start:stop] = clipped_median(np.stack([m[start:stop] for m in flat_maps]))
        del flat_maps, maps
        for p in self.paths:
            p.unlink(missing_ok=True)
        return out.reshape(self.shape)


# ------------------------------------------------------------------------------------------ masters


@dataclass
class Master:
    role: str  # "bias", "dark", "dark-flat", "flat"
    pixels: np.ndarray
    source: str  # "built" or "uploaded"
    frames_used: int
    frames_available: int
    saturation: float  # of the inputs: 1.0 for normalized data
    exposure: float | None = None  # darks, dark-flats
    includes_bias: bool = True  # darks
    calibrated_with: str | None = None  # flats: "dark-flat", "bias", "uploaded-master" or None
    names: list[str] = field(default_factory=list)
    notes: list[str] = field(default_factory=list)

    def info(self) -> dict[str, Any]:
        return {"source": self.source, "frames": self.frames_used, "framesAvailable": self.frames_available}


def _rescale(pixels: np.ndarray, master_saturation: float, frame_saturation: float) -> tuple[np.ndarray, bool]:
    """A master's offset pixels in the light's units: normalized (saturation 1) vs ADU (module docstring)."""
    if master_saturation <= 1.0 < frame_saturation:
        return pixels * np.float32(frame_saturation), True
    if frame_saturation <= 1.0 < master_saturation:
        return pixels / np.float32(master_saturation), True
    return pixels, False


def _pick_master(rows: list[Row]) -> Row:
    def frames(r: Row) -> int:
        return (r.get("stack") or {}).get("framesFromHeader") or 0
    return max(rows, key=frames)  # max() keeps the first of equals


# ------------------------------------------------------------------------------------------ plan


@dataclass
class GroupPlan:
    lights: list[Row]
    layout: str
    exposure: float | None
    darks_status: str
    darks: list[Row]
    bias: list[Row]
    flats: list[Row]
    flat_offset_role: str | None  # "dark-flat", "bias" or None
    flat_offset: list[Row]
    messages: list[str]


def plan(rows: list[Row]) -> list[GroupPlan]:
    """What each science group will be calibrated with (module docstring)."""
    out = []
    for g in quality.science_groups(rows):
        lights, by_type, size, binning, layout = g["lights"], g["byType"], g["size"], g["binning"], g["layout"]
        exposure = quality._median(_exposure(r) for r in lights)
        temperature = quality._median((r.get("headerHints") or {}).get("sensorTemperatureC") for r in lights)
        dark_check, darks = quality.match_darks(exposure, temperature, binning, size, layout, by_type)
        flat_check, flats = quality.match_flats(g["filter"], binning, size, layout, by_type)
        _, offsets = quality.match_flat_calibration(flats, binning, size, layout, by_type)
        bias = [b for b in by_type["bias"] if quality._fits_frame(b, size, binning, layout)]
        messages = [m for m in (dark_check["message"], flat_check["message"]) if m]
        if offsets["dark-flat"]:
            role, offset = "dark-flat", offsets["dark-flat"]
        elif offsets["bias"]:
            role, offset = "bias", offsets["bias"]
        else:
            role, offset = None, []
        out.append(GroupPlan(lights=lights, layout=layout, exposure=exposure, darks_status=dark_check["status"],
                             darks=darks, bias=bias, flats=flats, flat_offset_role=role, flat_offset=offset,
                             messages=messages))
    return out


# ------------------------------------------------------------------------------------------ calibrator


class Calibrator:
    """Calibrates lights in memory. ROWS: the response's analysis rows (after analysis; quality.apply not
    required). LOAD(row) → the row's image as a readers.Frame (the caller fetches the file). Masters are built
    lazily, the first time a group's light is calibrated, and cached by the frames they come from."""

    def __init__(self, rows: list[Row], load: Loader, *, scratch: Path | None = None,
                 memory_bytes: int = MEMORY_BYTES, scratch_bytes: int = SCRATCH_BYTES):
        self.load = load
        self.scratch = scratch
        self.memory_bytes = memory_bytes
        self.scratch_bytes = scratch_bytes
        self.plans = plan(rows)
        self._group_of: dict[tuple, GroupPlan] = {row_key(r): p for p in self.plans for r in p.lights}
        self._masters: dict[tuple, Master | None] = {}

    # -- building

    @contextmanager
    def _workdir(self) -> Iterator[Path]:
        d = Path(tempfile.mkdtemp(prefix="calibration-", dir=self.scratch))
        try:
            yield d
        finally:
            shutil.rmtree(d, ignore_errors=True)

    def _build(self, role: str, rows: list[Row], layout: str, *, offset: Master | None = None) -> Master | None:
        """Combines ROWS (single frames) into a master; flats have OFFSET subtracted and are normalized."""
        notes: list[str] = []
        image = rows[0].get("image") or {}
        planes = 3 if layout == "rgb" else 1
        per_frame = max(int(image.get("width") or 1) * int(image.get("height") or 1) * planes * 4, 1)
        chosen = [rows[i] for i in _subset(len(rows), max(1, self.scratch_bytes // per_frame))]
        saturation: float | None = None
        with self._workdir() as work:
            combiner = Combiner(work, memory_bytes=self.memory_bytes)
            for row in chosen:
                frame = self.load(row)
                pixels = frame.pixels
                if offset is not None:
                    off, _ = _rescale(offset.pixels, offset.saturation, frame.saturation)
                    if off.shape != pixels.shape:
                        notes.append(f"{label(row)}: not the size of the {offset.role} master; left out.")
                        continue
                    pixels = pixels - off
                if role == "flat":
                    pixels = normalize(pixels, layout)
                if not combiner.add(pixels):
                    notes.append(f"{label(row)}: not the size of the other {role} frames; left out.")
                    continue
                saturation = frame.saturation if saturation is None else saturation
            if not combiner.paths:
                return None
            used = len(combiner.paths)
            pixels = combiner.combine()
        if role == "flat":
            pixels = normalize(pixels, layout)
        if used < len(rows):
            notes.append(f"The {role} master combines {used} of {len(rows)} frames (scratch space limit).")
        exposures = [e for e in (_exposure(r) for r in rows) if e is not None]
        return Master(role=role, pixels=pixels, source="built", frames_used=used, frames_available=len(rows),
                      saturation=float(saturation or 1.0),
                      exposure=float(np.median(exposures)) if exposures else None,
                      calibrated_with=(offset.role if offset is not None else None) if role == "flat" else None,
                      names=[label(r) for r in chosen], notes=notes)

    def _uploaded(self, role: str, row: Row, layout: str, available: int) -> Master:
        frame = self.load(row)
        pixels = normalize(frame.pixels, layout) if role == "flat" else frame.pixels
        m = Master(role=role, pixels=pixels, source="uploaded", frames_used=1, frames_available=available,
                   saturation=frame.saturation, exposure=_exposure(row), names=[label(row)],
                   notes=[f"Uploaded master {label(row)} used for the {role}."])
        if role == "flat":
            m.calibrated_with = "uploaded-master"
        return m

    def _master(self, role: str, rows: list[Row], layout: str, *, offset: Master | None = None) -> Master | None:
        """The master for ROLE from ROWS: an uploaded master if any, else built (cached)."""
        if not rows:
            return None
        masters = [r for r in rows if is_master(r)]
        key = (role, layout, tuple(sorted(row_key(r) for r in rows)),
               None if offset is None else (offset.role, tuple(offset.names)))
        if key not in self._masters:
            self._masters[key] = (self._uploaded(role, _pick_master(masters), layout, len(rows)) if masters
                                  else self._build(role, rows, layout, offset=offset))
        return self._masters[key]

    def _group_masters(self, p: GroupPlan) -> dict[str, Any]:
        """The group's masters and notes, built once (the cache makes repeated calls cheap)."""
        notes: list[str] = []
        bias = self._master("bias", p.bias, p.layout)
        darks = p.darks
        if p.darks_status == "scalable" and darks:
            longest = max(_exposure(d) or 0.0 for d in darks)
            darks = [d for d in darks if quality._exposure_close(_exposure(d) or 0.0, longest)]
            masters = [d for d in darks if is_master(d)]
            darks = masters or darks
        dark = self._master("dark", darks, p.layout)
        if dark is not None and dark.source == "uploaded" and bias is not None:
            b, _ = _rescale(bias.pixels, bias.saturation, dark.saturation)
            dark_median, bias_median = float(np.nanmedian(dark.pixels)), float(np.nanmedian(b))
            if bias_median > 0 and dark_median < DARK_CURRENT_ONLY_RATIO * bias_median:
                dark.includes_bias = False
        offset = None
        if p.flat_offset_role is not None:
            offset = self._master(p.flat_offset_role, p.flat_offset, p.layout)
        flat_rows = p.flats
        flat = self._master("flat", flat_rows, p.layout, offset=None if any(is_master(f) for f in flat_rows)
                            else offset)
        for m in (bias, dark, offset, flat):
            if m is not None:
                notes += m.notes
        return {"bias": bias, "dark": dark, "flat": flat, "notes": list(dict.fromkeys(notes))}

    # -- applying

    def group_of(self, row: Row) -> GroupPlan | None:
        return self._group_of.get(row_key(row))

    def calibrate(self, row: Row, frame: Frame) -> tuple[np.ndarray, dict[str, Any]]:
        """(the calibrated pixels, float32 and the frame's shape; the record). FRAME is the row's image."""
        p = self.group_of(row)
        pixels = frame.pixels.astype(np.float32, copy=True)
        record = empty_record(frame.color)
        if p is None:
            record["missing"] = ["bias", "dark", "flat"]
            record["notes"].append("Not a single science frame in a calibration group: not calibrated.")
            return pixels, record
        record["notes"] += p.messages
        try:
            m = self._group_masters(p)
        except Exception as err:  # a calibration file that can't be read: the light stays uncalibrated, said so
            record["missing"] = ["bias", "dark", "flat"]
            record["notes"].append(f"Calibration frames could not be read ({type(err).__name__}).")
            return pixels, record
        record["notes"] += m["notes"]
        rescaled = False
        bias, dark, flat = m["bias"], m["dark"], m["flat"]

        def fits(master: Master | None) -> bool:
            if master is None:
                return False
            if master.pixels.shape != pixels.shape:
                record["notes"].append(f"The {master.role} master is not the light's size; not applied.")
                return False
            return True

        bias_ok, dark_ok, flat_ok = fits(bias), fits(dark), fits(flat)
        if dark_ok and p.darks_status == "scalable" and not bias_ok:
            dark_ok = False  # no bias to scale with (shape mismatch)
        if dark_ok:
            assert dark is not None
            d, r1 = _rescale(dark.pixels, dark.saturation, frame.saturation)
            b = None
            if bias_ok:
                assert bias is not None
                b, r2 = _rescale(bias.pixels, bias.saturation, frame.saturation)
                rescaled |= r2
            rescaled |= r1
            light_exposure = _exposure(row) if _exposure(row) is not None else p.exposure
            scale = None
            if p.darks_status == "scalable" and b is not None and dark.exposure and light_exposure is not None:
                scale = light_exposure / dark.exposure
                current = d - b if dark.includes_bias else d
                pixels -= b + current * np.float32(scale)
                record["bias"] = {"applied": True, **_info(bias)}
            elif not dark.includes_bias and b is not None:
                pixels -= b + d
                record["bias"] = {"applied": True, **_info(bias)}
            else:
                pixels -= d
                if dark.includes_bias:
                    record["bias"] = {"applied": False, "includedInDark": True}
                else:
                    record["notes"].append("The uploaded master dark looks bias-subtracted and there is no "
                                           "bias: the offset stays in the light.")
            record["dark"] = {"applied": True, **dark.info(), "match": "scaled" if scale is not None else "matched",
                              "exposureSeconds": dark.exposure, "scale": scale,
                              "includesBias": dark.includes_bias}
        elif bias_ok:
            assert bias is not None
            b, r = _rescale(bias.pixels, bias.saturation, frame.saturation)
            rescaled |= r
            pixels -= b
            record["bias"] = {"applied": True, **bias.info()}
        if flat_ok:
            assert flat is not None
            f = flat.pixels
            with np.errstate(divide="ignore", invalid="ignore"):
                usable = np.isfinite(f) & (f >= np.float32(FLAT_MIN))
                pixels = np.where(usable, pixels / np.where(usable, f, np.float32(1.0)), np.float32(np.nan))
            record["flat"] = {"applied": True, **flat.info(), "normalization": _normalization(frame.color),
                              "calibratedWith": flat.calibrated_with, "maskedPixels": int((~usable).sum())}
        record["rescaled"] = rescaled
        if rescaled:
            record["notes"].append("Masters and light differ in scale (normalized vs ADU): rescaled by the light's "
                                   "saturation level.")
        missing = []
        if not (record["bias"]["applied"] or record["bias"].get("includedInDark")):
            missing.append("bias")
        if not record["dark"]["applied"]:
            missing.append("dark")
        if not record["flat"]["applied"]:
            missing.append("flat")
        elif record["flat"]["calibratedWith"] is None:
            missing.append("flat-calibration")
        record["missing"] = missing
        record["complete"] = not missing
        record["notes"] = list(dict.fromkeys(n for n in record["notes"] if n))
        return pixels.astype(np.float32, copy=False), record


def _info(master: Master | None) -> dict[str, Any]:
    return master.info() if master is not None else {}


def _normalization(layout: str) -> str:
    return {"cfa": "per-channel (2×2 mosaic)", "rgb": "per-channel (planes)"}.get(layout, "whole-frame")


def empty_record(layout: str) -> dict[str, Any]:
    """The per-frame record with nothing applied."""
    return {
        "layout": layout,
        "bias": {"applied": False},
        "dark": {"applied": False},
        "flat": {"applied": False},
        "rescaled": False,
        "missing": [],
        "complete": False,
        "notes": [],
    }
