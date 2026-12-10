# SPDX-License-Identifier: Apache-2.0
"""SER video reader (docs/design/frame-analysis.md §3): our own, from the SER format description (Lucam Recorder's
format, version 3, as published with SER Player; the same layout as shared/responses/ser.ts).

Layout (little-endian): a 178-byte header — FileID "LUCAM-RECORDER" (14), LuID (int32 @14), ColorID (@18),
LittleEndian (@22), ImageWidth (@26), ImageHeight (@30), PixelDepthPerPlane (@34), FrameCount (@38), Observer,
Instrument, Telescope (40 bytes each @42, @82, @122; never read here), DateTime (int64 @162), DateTime_UTC (int64
@170) — then FrameCount frames of width × height × planes samples (1 byte for depth ≤ 8, else 2), row 0 at the
top, then optionally a trailer of FrameCount int64 UTC timestamps in .NET ticks (100 ns since 0001-01-01).

- ColorID: 0 mono; 8–11 Bayer RGGB, GRBG, GBRG, BGGR; 16–19 CYYM, YCMY, YMCY, MYYC; 100 RGB, 101 BGR (3 planes,
  interleaved per pixel). Bayer files are a CFA mosaic with the pattern from the header (method "format").
- 16-bit byte order: the LittleEndian field is written inconsistently by capture programs (the specification says
  1 = little-endian, but many write 0 for little-endian data). For depth < 16 the order that keeps the first
  frame's samples within the depth wins; otherwise the order that makes neighbouring samples similar (the wrong
  order moves the noisy low byte up); only when neither decides is the field followed as the specification says.
- Bounded: the frame size and count are checked against the file size before anything is read; frames beyond the
  end of a truncated file are not counted; at most ReadOptions.max_samples frames are read, every Nth.
- Timing: the trailer counts when the file holds all of it. Timestamps "present" when every one is non-zero,
  "partial" when some are, "invalid" when they go backwards; the frame rate is 1 ÷ the median interval.
"""
from __future__ import annotations

import struct
from collections.abc import Iterator
from pathlib import Path

import numpy as np

from .readers import MAX_PIXELS, Frame, ReadFailure, ReadOptions, VideoInfo, sample_step, timing, to_frame

HEADER_BYTES = 178
FILE_ID = b"LUCAM-RECORDER"
TICKS_PER_SECOND = 10_000_000
#: Seconds from 0001-01-01 (the trailer's epoch, .NET ticks, UTC) to 1970-01-01.
UNIX_EPOCH_TICKS_SECONDS = 62_135_596_800
COLOR_IDS: dict[int, tuple[str, str | None]] = {
    0: ("mono", None),
    8: ("cfa", "RGGB"), 9: ("cfa", "GRBG"), 10: ("cfa", "GBRG"), 11: ("cfa", "BGGR"),
    16: ("cfa", "CYYM"), 17: ("cfa", "YCMY"), 18: ("cfa", "YMCY"), 19: ("cfa", "MYYC"),
    100: ("rgb", "RGB"), 101: ("rgb", "BGR"),
}


class SerHeader:
    def __init__(self, raw: bytes, size: int):
        if len(raw) < len(FILE_ID) or not raw.startswith(FILE_ID):
            raise ReadFailure("unreadable", "The file does not start with a SER header.")
        if len(raw) < HEADER_BYTES:
            raise ReadFailure("truncated", "The SER header is shorter than 178 bytes.")
        color_id, little, width, height, depth, count = struct.unpack_from("<6i", raw, 18)
        if color_id not in COLOR_IDS:
            raise ReadFailure("unsupported-layout", "The SER file has an unknown colour layout.")
        if width <= 0 or height <= 0 or width * height > MAX_PIXELS:
            raise ReadFailure("unreadable" if width <= 0 or height <= 0 else "too-large",
                              "The SER frame size is not usable.")
        if not 1 <= depth <= 16:
            raise ReadFailure("unreadable", "The SER pixel depth is not valid.")
        if count < 0:
            raise ReadFailure("unreadable", "The SER frame count is not valid.")
        self.layout, self.pattern = COLOR_IDS[color_id]
        self.little_endian_field = little
        self.width, self.height, self.depth, self.declared = width, height, depth, count
        self.planes = 3 if self.layout == "rgb" else 1
        self.sample_bytes = 1 if depth <= 8 else 2
        self.frame_bytes = width * height * self.planes * self.sample_bytes
        available = max(0, size - HEADER_BYTES)
        self.frames = min(count, available // self.frame_bytes)
        trailer_at = HEADER_BYTES + count * self.frame_bytes
        self.trailer_at = trailer_at if self.frames == count and size >= trailer_at + 8 * count and count > 0 else None


class SerReader:
    extensions = (".ser",)

    def video(self, path: Path, options: ReadOptions | None = None) -> _SerVideo:
        return _SerVideo(path, options or ReadOptions())


class _SerVideo:
    def __init__(self, path: Path, options: ReadOptions):
        self.path, self.options = path, options
        size = path.stat().st_size
        with open(path, "rb") as f:
            self.header = SerHeader(f.read(HEADER_BYTES), size)
        if self.header.frames == 0:
            raise ReadFailure("truncated" if self.header.declared else "empty", "The SER file holds no complete frame.")
        self.sample_every = sample_step(self.header.frames, options)
        self._dtype: np.dtype | None = None

    def _sample_dtype(self, first: bytes) -> np.dtype:
        h = self.header
        if h.sample_bytes == 1:
            return np.dtype(np.uint8)
        le, be = np.frombuffer(first, "<u2"), np.frombuffer(first, ">u2")
        if h.depth < 16:
            limit = (1 << h.depth) - 1
            le_ok, be_ok = bool((le <= limit).all()), bool((be <= limit).all())
            if le_ok != be_ok:
                return np.dtype("<u2") if le_ok else np.dtype(">u2")
        # The right byte order makes neighbouring samples similar; the wrong one moves the noisy low byte up.
        w = h.width * h.planes
        rows = len(le) // w
        if rows and w > 1:
            rough_le = float(np.median(np.abs(np.diff(le[: rows * w].reshape(rows, w).astype(np.int64), axis=1))))
            rough_be = float(np.median(np.abs(np.diff(be[: rows * w].reshape(rows, w).astype(np.int64), axis=1))))
            if rough_le * 4 < rough_be:
                return np.dtype("<u2")
            if rough_be * 4 < rough_le:
                return np.dtype(">u2")
        return np.dtype(">u2") if h.little_endian_field == 0 and h.depth == 16 else np.dtype("<u2")

    def samples(self) -> Iterator[Frame]:
        h = self.header
        n = 0
        with open(self.path, "rb") as f:
            for i in range(0, h.frames, self.sample_every):
                if n >= self.options.max_samples:
                    break
                f.seek(HEADER_BYTES + i * h.frame_bytes)
                buf = f.read(h.frame_bytes)
                if len(buf) < h.frame_bytes:
                    raise ReadFailure("truncated", "The SER file ends inside a frame.")
                if self._dtype is None:
                    self._dtype = self._sample_dtype(buf)
                data = np.frombuffer(buf, self._dtype).astype(self._dtype.newbyteorder("="))
                saturation = float((1 << h.depth) - 1)
                if h.layout == "rgb":
                    planes = data.reshape(h.height, h.width, 3).transpose(2, 0, 1)
                    if h.pattern == "BGR":
                        planes = planes[::-1]
                    frame = to_frame(planes, {}, None, color="rgb", color_method="format", format="ser",
                                     saturation=saturation, video_frame=i)
                elif h.layout == "cfa":
                    frame = to_frame(data.reshape(h.height, h.width), {}, None, color="cfa", cfa_pattern=h.pattern,
                                     color_method="format", format="ser", saturation=saturation, video_frame=i)
                else:
                    frame = to_frame(data.reshape(h.height, h.width), {}, None, format="ser", saturation=saturation,
                                     video_frame=i)
                n += 1
                yield frame

    def frame_times(self) -> np.ndarray:
        """Each frame's timestamp from the trailer as Unix seconds (UTC), NaN where it has none (photometry)."""
        h = self.header
        out = np.full(h.frames, np.nan)
        if h.trailer_at is None:
            return out
        with open(self.path, "rb") as f:
            f.seek(h.trailer_at)
            ticks = np.frombuffer(f.read(8 * h.declared), "<i8")[: h.frames]
        valid = ticks > 0
        out[: ticks.size][valid] = ticks[valid].astype(np.float64) / TICKS_PER_SECOND - UNIX_EPOCH_TICKS_SECONDS
        return out

    def info(self) -> VideoInfo:
        h = self.header
        info = VideoInfo(frames=h.frames, frames_from_header=h.declared, timestamps="none", time_source="none")
        if h.trailer_at is None:
            return info
        with open(self.path, "rb") as f:
            f.seek(h.trailer_at)
            ticks = np.frombuffer(f.read(8 * h.declared), "<i8")
        valid = ticks > 0
        base = int(ticks[valid].min()) if valid.any() else 0  # keeps 100 ns resolution in float64
        return timing(info, (ticks - base).astype(np.float64) / TICKS_PER_SECOND, valid, "ser-trailer")
