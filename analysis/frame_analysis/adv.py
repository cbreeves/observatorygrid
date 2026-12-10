# SPDX-License-Identifier: Apache-2.0
"""ADV (Astro Digital Video, IOTA occultation video) version 2 reader (docs/design/frame-analysis.md §3): our own,
written from "FSTS and ADV File Formats, Version 2.1 Specification" (ADV Standard Working Group, 04-May-2020,
http://www.hristopavlov.net/adv/AdvFileFormat-v2.1.pdf). Table numbers below are the specification's.

File (little-endian throughout, Table 3–4): magic 0x46545346 ("FSTF"), revision 2, a zero UInt32, the offsets of
the index table, system metadata table and user metadata table (UInt64 each); then the data streams (UInt8 count;
per stream a UTF8String name, UInt32 frame count, UInt64 clock frequency, UInt32 accuracy, UInt64 metadata offset)
and the sections (UInt8 count; per section a UTF8String name and UInt64 configuration offset). UTF8String = UInt16
byte length + bytes. ADV uses streams MAIN and CALIBRATION and sections IMAGE and STATUS.

- IMAGE configuration (Table 11, 13): version, width, height, camera bit depth, the image layouts (id; version,
  bits per pixel, tags DATA-LAYOUT, SECTION-DATA-COMPRESSION, ROI-COUNT…), and section tags (IMAGE-BYTE-ORDER,
  IMAGE-MAX-PIXEL-VALUE, IMAGE-BAYER-PATTERN, SECTION-DATA-REDUNDANCY-CHECK).
- STATUS configuration (Table 16–17): version, UTC accuracy (UInt64), and the status entries (name, type code:
  0 Int8, 1 Int16, 2 Int32, 3 Int64, 4 Real, 5 UTF8String).
- Index table (Table 7–9): UInt8 stream count, a UInt32 offset per stream (from the table's start); each block a
  UInt32 count and 20-byte entries (UInt64 elapsed ticks, UInt64 frame offset, UInt32 length without the magic).
- Frame (Table 6, 15, 18): magic 0xEE0122FF, stream id, start and end ticks (Int64); IMAGE block: UInt32 size,
  layout id, frame type, pixels (+ CRC32 when SECTION-DATA-REDUNDANCY-CHECK is set); STATUS block: UInt32 size,
  UInt64 UTC time of mid-exposure in ns since 2010-01-01T00:00:00 UTC, UInt32 exposure (ns), UInt8 count, then per
  entry its 0-based index and value.
- Pixels: FULL-IMAGE-RAW (8 or 16 bits, the byte order from IMAGE-BYTE-ORDER, default little-endian),
  12BIT-IMAGE-PACKED (two pixels in three bytes: 0x123, 0xABC → 12 3A BC), 8BIT-COLOR-IMAGE (RGB or BGR from
  IMAGE-BAYER-PATTERN). Compressed layouts (QUICKLZ, LAGARITH16) and ROI layouts are not read: the file gets an
  `unsupported-layout` row.

We read the MAIN stream only; CALIBRATION frames are not analyzed. The metadata tables (which may hold the site's
LATITUDE/LONGITUDE) are never read (request-responses.md §6). A file without a usable index (an interrupted
recording, §"Reconstruction of a Corrupted File") is walked frame by frame from the frame magic. Everything is
bounded by the file size: counts, offsets and sizes are checked before anything is allocated.
"""
from __future__ import annotations

import struct
from collections.abc import Iterator
from dataclasses import dataclass, field
from pathlib import Path
from typing import BinaryIO

import numpy as np

from .readers import (CFA_PATTERN, MAX_FILE_BYTES, MAX_PIXELS, Frame, ReadFailure, ReadOptions, VideoInfo,
                      sample_step, timing, to_frame)

FILE_MAGIC = 0x46545346
FRAME_MAGIC = 0xEE0122FF
FRAME_MAGIC_BYTES = struct.pack("<I", FRAME_MAGIC)
HEADER_BYTES = 0x21
INDEX_ENTRY_BYTES = 20
FRAME_PREFIX_BYTES = 4 + 1 + 8 + 8
MAX_STATUS_BYTES = 1 << 20
MAX_FRAMES = 5_000_000  # ≈ 2 days at 25 fps; the index offsets are kept as ints
SCAN_CHUNK = 1 << 20
NS_PER_SECOND = 1_000_000_000
#: 2010-01-01T00:00:00 UTC (the STATUS section's epoch) as Unix seconds.
ADV_EPOCH_UNIX_SECONDS = 1_262_304_000
TYPE_SIZES = {0: 1, 1: 2, 2: 4, 3: 8, 4: 4}  # 5 is a UTF8String
STATUS_TYPES = set(TYPE_SIZES) | {5}
RGB_PATTERNS = ("RGB", "BGR")


def _fail(message: str, code: str = "unreadable") -> ReadFailure:
    return ReadFailure(code, message)


class _Cursor:
    """Bounded reads from an open file: every read is checked against the file's size."""

    def __init__(self, f: BinaryIO, size: int, pos: int = 0):
        self.f, self.size, self.pos = f, size, pos

    def bytes(self, n: int) -> bytes:
        if n < 0 or self.pos + n > self.size:
            raise _fail("The ADV file ends inside a structure.", "truncated")
        self.f.seek(self.pos)
        b = self.f.read(n)
        if len(b) != n:
            raise _fail("The ADV file ends inside a structure.", "truncated")
        self.pos += n
        return b

    def u8(self) -> int:
        return self.bytes(1)[0]

    def u16(self) -> int:
        return struct.unpack("<H", self.bytes(2))[0]

    def u32(self) -> int:
        return struct.unpack("<I", self.bytes(4))[0]

    def u64(self) -> int:
        return struct.unpack("<Q", self.bytes(8))[0]

    def i64(self) -> int:
        return struct.unpack("<q", self.bytes(8))[0]

    def text(self) -> str:
        return self.bytes(self.u16()).decode("utf-8", errors="replace")

    def tags(self, count: int) -> dict[str, str]:
        out: dict[str, str] = {}
        for _ in range(count):
            name = self.text()
            out.setdefault(name.upper(), self.text())
        return out


@dataclass
class Layout:
    bpp: int
    tags: dict[str, str]


@dataclass
class AdvFile:
    size: int
    index_offset: int
    streams: list[tuple[str, int]]  # (name, frame count)
    width: int = 0
    height: int = 0
    camera_bpp: int = 0
    layouts: dict[int, Layout] = field(default_factory=dict)
    image_tags: dict[str, str] = field(default_factory=dict)
    status_entries: list[tuple[str, int]] = field(default_factory=list)

    @property
    def main(self) -> int:
        for i, (name, _) in enumerate(self.streams):
            if name.upper() == "MAIN":
                return i
        return 0

    @property
    def big_endian(self) -> bool:
        return self.image_tags.get("IMAGE-BYTE-ORDER", "").upper() == "BIG-ENDIAN"

    @property
    def crc(self) -> bool:
        return bool(self.image_tags.get("SECTION-DATA-REDUNDANCY-CHECK"))

    @property
    def pattern(self) -> str:
        return self.image_tags.get("IMAGE-BAYER-PATTERN", "MONOCHROME").strip().upper() or "MONOCHROME"

    @property
    def saturation(self) -> float:
        try:
            v = float(self.image_tags["IMAGE-MAX-PIXEL-VALUE"])
            if 0 < v <= 2**32:
                return v
        except (KeyError, ValueError):
            pass
        return float((1 << min(max(self.camera_bpp, 1), 32)) - 1)


def parse_header(f: BinaryIO, size: int) -> AdvFile:
    c = _Cursor(f, size)
    if size < HEADER_BYTES + 1:
        raise _fail("The file is too short to be ADV.", "truncated")
    if c.u32() != FILE_MAGIC:
        raise _fail("The file does not start with an ADV header.")
    version = c.u8()
    if version != 2:
        raise _fail(f"This is ADV version {version}; only version 2 is read.", "unsupported-format")
    c.u32()  # reserved, MUST be zero; not enforced (it carries nothing we use)
    index_offset = c.u64()
    c.u64()  # system metadata table: never read (it may hold the site's coordinates)
    c.u64()  # user metadata table: never read
    streams = []
    for _ in range(c.u8()):
        name = c.text()
        frames = c.u32()
        c.u64()  # clock frequency
        c.u32()  # accuracy
        c.u64()  # stream metadata: never read
        streams.append((name, frames))
    sections = {}
    for _ in range(c.u8()):
        name = c.text().upper()
        sections[name] = c.u64()
    if not streams:
        raise _fail("The ADV file defines no data stream.")
    adv = AdvFile(size=size, index_offset=index_offset, streams=streams)
    if "IMAGE" not in sections:
        raise _fail("The ADV file has no IMAGE section.", "unsupported-layout")
    _parse_image(_Cursor(f, size, sections["IMAGE"]), adv)
    if "STATUS" in sections:
        _parse_status(_Cursor(f, size, sections["STATUS"]), adv)
    return adv


def _parse_image(c: _Cursor, adv: AdvFile) -> None:
    c.u8()  # section version
    adv.width, adv.height, adv.camera_bpp = c.u32(), c.u32(), c.u8()
    if adv.width <= 0 or adv.height <= 0:
        raise _fail("The ADV image size is not valid.")
    if adv.width * adv.height > MAX_PIXELS:
        raise _fail(f"The ADV frames have more than {MAX_PIXELS // 1_000_000} million pixels.", "too-large")
    for _ in range(c.u8()):
        layout_id = c.u8()
        c.u8()  # layout version
        bpp = c.u8()
        adv.layouts[layout_id] = Layout(bpp=bpp, tags=c.tags(c.u8()))
    adv.image_tags = c.tags(c.u8())


def _parse_status(c: _Cursor, adv: AdvFile) -> None:
    c.u8()  # section version
    c.u64()  # UTC accuracy (ns)
    for _ in range(c.u8()):
        adv.status_entries.append((c.text(), c.u8()))


# ------------------------------------------------------------------------------------------ frames


def index_entries(f: BinaryIO, adv: AdvFile) -> list[int] | None:
    """The MAIN stream's frames from the index table, or None when there is no usable index."""
    if not 0 < adv.index_offset < adv.size:
        return None
    try:
        c = _Cursor(f, adv.size, adv.index_offset)
        count = c.u8()
        offsets = [c.u32() for _ in range(count)]
        if adv.main >= count:
            return None
        c = _Cursor(f, adv.size, adv.index_offset + offsets[adv.main])
        n = c.u32()
        if n > MAX_FRAMES or n * INDEX_ENTRY_BYTES > adv.size - c.pos:
            return None
        raw = c.bytes(n * INDEX_ENTRY_BYTES)
    except ReadFailure:
        return None
    entries = np.frombuffer(raw, dtype=np.dtype([("elapsed", "<u8"), ("offset", "<u8"), ("length", "<u4")]))
    return [int(o) for o in entries["offset"]]


def scan_frames(f: BinaryIO, adv: AdvFile) -> list[int]:
    """Without an index: frames found by their magic and a consistent structure, MAIN stream only."""
    refs: list[int] = []
    pos = HEADER_BYTES
    while pos < adv.size and len(refs) < MAX_FRAMES:
        found = _find(f, FRAME_MAGIC_BYTES, pos, adv.size)
        if found < 0:
            break
        try:
            stream, end = _frame_extent(f, adv, found)
        except ReadFailure:
            pos = found + 1
            continue
        if stream == adv.main:
            refs.append(found)
        pos = end
    return refs


def _find(f: BinaryIO, needle: bytes, start: int, size: int) -> int:
    pos = start
    while pos < size:
        f.seek(pos)
        chunk = f.read(min(SCAN_CHUNK, size - pos))
        if not chunk:
            return -1
        k = chunk.find(needle)
        if k >= 0:
            return pos + k
        if len(chunk) < len(needle):
            return -1
        pos += len(chunk) - len(needle) + 1
    return -1


def _frame_extent(f: BinaryIO, adv: AdvFile, at: int) -> tuple[int, int]:
    """(stream id, end offset) of the frame at AT, checking its structure."""
    c = _Cursor(f, adv.size, at)
    if c.u32() != FRAME_MAGIC:
        raise _fail("An ADV frame does not start with the frame magic.")
    stream = c.u8()
    c.i64(), c.i64()
    image_size = c.u32()
    if image_size < 2 or c.pos + image_size > adv.size:
        raise _fail("An ADV frame's image block is not valid.", "truncated")
    c.pos += image_size
    status_size = c.u32()
    if status_size > MAX_STATUS_BYTES or c.pos + status_size > adv.size:
        raise _fail("An ADV frame's status block is not valid.", "truncated")
    return stream, c.pos + status_size


def _frame_start(f: BinaryIO, adv: AdvFile, offset: int) -> int:
    """The index's offset points at the frame magic (or, in some writers, just after it)."""
    for at in (offset, offset - 4):
        if 0 <= at and at + 4 <= adv.size:
            f.seek(at)
            if f.read(4) == FRAME_MAGIC_BYTES:
                return at
    raise _fail("An ADV index entry does not point at a frame.")


@dataclass
class Status:
    utc_ns: int
    gps_fix: int | None


def read_status(f: BinaryIO, adv: AdvFile, at: int) -> Status:
    c = _Cursor(f, adv.size, at + FRAME_PREFIX_BYTES)
    image_size = c.u32()
    c.pos += image_size
    size = c.u32()
    if size < 13 or size > MAX_STATUS_BYTES:
        raise _fail("An ADV status block is not valid.")
    end = c.pos + size
    body = _Cursor(f, min(adv.size, end), c.pos)
    utc = body.u64()
    body.u32()  # exposure (ns): a recorder's value, not used
    fix_index = next((i for i, (name, _) in enumerate(adv.status_entries) if name == "SatelliteFixStatus"), None)
    gps_fix = None
    try:
        for _ in range(body.u8()):
            i = body.u8()
            if i >= len(adv.status_entries):
                break
            kind = adv.status_entries[i][1]
            if kind == 5:
                body.text()
                continue
            if kind not in TYPE_SIZES:
                break
            raw = body.bytes(TYPE_SIZES[kind])
            if i == fix_index and kind == 0:
                gps_fix = struct.unpack("<b", raw)[0]
    except ReadFailure:
        pass  # a damaged entry list still leaves the frame's time
    return Status(utc_ns=utc, gps_fix=gps_fix)


def decode_pixels(raw: bytes, adv: AdvFile, layout: Layout) -> tuple[np.ndarray, str]:
    """(pixels, colour layout) of one frame's IMAGE data."""
    w, h = adv.width, adv.height
    kind = layout.tags.get("DATA-LAYOUT", "").upper()
    if layout.tags.get("SECTION-DATA-COMPRESSION", "UNCOMPRESSED").upper() != "UNCOMPRESSED":
        raise _fail("Compressed ADV frames (QuickLZ, Lagarith16) are not read in this version.", "unsupported-layout")
    try:
        rois = int(layout.tags.get("ROI-COUNT", "0") or 0)
    except ValueError:
        rois = 1
    if rois > 0:
        raise _fail("ADV frames recorded as regions of interest are not read in this version.", "unsupported-layout")
    if kind == "FULL-IMAGE-RAW" and layout.bpp == 8:
        need, decode = w * h, lambda b: np.frombuffer(b, np.uint8).reshape(h, w)
    elif kind == "FULL-IMAGE-RAW" and layout.bpp == 16:
        dt = np.dtype(">u2" if layout.tags.get("IMAGE-BYTE-ORDER", "").upper() == "BIG-ENDIAN" or adv.big_endian
                      else "<u2")
        need, decode = 2 * w * h, lambda b: np.frombuffer(b, dt).reshape(h, w).astype(np.uint16)
    elif kind == "12BIT-IMAGE-PACKED":
        need, decode = (3 * w * h + 1) // 2, lambda b: unpack12(b, w * h).reshape(h, w)
    elif kind == "8BIT-COLOR-IMAGE":
        if adv.pattern not in RGB_PATTERNS:
            raise _fail("An ADV colour layout needs IMAGE-BAYER-PATTERN RGB or BGR.")
        need = 3 * w * h

        def decode(b: bytes) -> np.ndarray:
            planes = np.frombuffer(b, np.uint8).reshape(h, w, 3).transpose(2, 0, 1)
            return planes[::-1] if adv.pattern == "BGR" else planes
    else:
        raise _fail("This ADV image layout is not read in this version.", "unsupported-layout")
    if len(raw) < need:
        raise _fail("An ADV frame holds fewer pixels than its size says.", "truncated")
    pixels = decode(raw[:need])
    return pixels, "rgb" if kind == "8BIT-COLOR-IMAGE" else "mono"


def unpack12(raw: bytes, n: int) -> np.ndarray:
    """Two 12-bit pixels per three bytes (0x123, 0xABC → 12 3A BC)."""
    b = np.frombuffer(raw, np.uint8)
    if len(b) % 3:
        b = np.concatenate([b, np.zeros(3 - len(b) % 3, np.uint8)])
    t = b.reshape(-1, 3).astype(np.uint16)
    out = np.empty(t.shape[0] * 2, np.uint16)
    out[0::2] = (t[:, 0] << 4) | (t[:, 1] >> 4)
    out[1::2] = ((t[:, 1] & 0x0F) << 8) | t[:, 2]
    return out[:n]


class AdvReader:
    extensions = (".adv",)

    def video(self, path: Path, options: ReadOptions | None = None) -> _AdvVideo:
        return _AdvVideo(path, options or ReadOptions())


class _AdvVideo:
    def __init__(self, path: Path, options: ReadOptions):
        self.path, self.options = path, options
        size = path.stat().st_size
        if size > MAX_FILE_BYTES:
            raise ReadFailure("too-large", "The file is larger than 40 GB.")
        with open(path, "rb") as f:
            self.adv = parse_header(f, size)
            refs = index_entries(f, self.adv)
            if refs is None:
                refs = scan_frames(f, self.adv)
        self.refs = refs
        if not refs:
            raise ReadFailure("empty", "The ADV file holds no frame of its main stream.")
        self.sample_every = sample_step(len(refs), options)

    def _cfa(self) -> tuple[str, str | None]:
        p = self.adv.pattern
        if p in ("MONOCHROME", *RGB_PATTERNS):
            return "mono", None
        return "cfa", p if CFA_PATTERN.match(p) else None

    def samples(self) -> Iterator[Frame]:
        adv, n = self.adv, 0
        color, pattern = self._cfa()
        with open(self.path, "rb") as f:
            for i in range(0, len(self.refs), self.sample_every):
                if n >= self.options.max_samples:
                    break
                at = _frame_start(f, adv, self.refs[i])
                c = _Cursor(f, adv.size, at + FRAME_PREFIX_BYTES)
                size = c.u32()
                if size < 2:
                    raise _fail("An ADV frame's image block is not valid.")
                layout_id = c.u8()
                c.u8()  # frame type (reserved)
                if layout_id not in adv.layouts:
                    raise _fail("An ADV frame uses an image layout the file does not define.")
                pixel_bytes = size - 2 - (4 if adv.crc else 0)
                pixels, kind = decode_pixels(c.bytes(max(0, pixel_bytes)), adv, adv.layouts[layout_id])
                if kind == "rgb":
                    frame = to_frame(pixels, {}, None, color="rgb", color_method="format", format="adv",
                                     saturation=255.0, video_frame=i)
                elif color == "cfa":
                    frame = to_frame(pixels, {}, None, color="cfa", cfa_pattern=pattern, color_method="format",
                                     format="adv", saturation=adv.saturation, video_frame=i)
                else:
                    frame = to_frame(pixels, {}, None, format="adv", saturation=adv.saturation, video_frame=i)
                n += 1
                yield frame

    def frame_times(self) -> np.ndarray:
        """Each frame's UTC mid-exposure as Unix seconds, NaN where its status has none (photometry)."""
        out = np.full(len(self.refs), np.nan)
        with open(self.path, "rb") as f:
            for i, ref in enumerate(self.refs):
                try:
                    st = read_status(f, self.adv, _frame_start(f, self.adv, ref))
                except ReadFailure:
                    continue
                if st.utc_ns > 0:
                    out[i] = st.utc_ns / NS_PER_SECOND + ADV_EPOCH_UNIX_SECONDS
        return out

    def info(self) -> VideoInfo:
        adv = self.adv
        times, fixes, fix_seen = [], 0, False
        with open(self.path, "rb") as f:
            for ref in self.refs:
                try:
                    st = read_status(f, adv, _frame_start(f, adv, ref))
                except ReadFailure:
                    times.append(0)
                    continue
                times.append(st.utc_ns)
                if st.gps_fix is not None:
                    fix_seen = True
                    fixes += st.gps_fix >= 2
        info = VideoInfo(frames=len(self.refs), frames_from_header=adv.streams[adv.main][1], timestamps="none",
                         time_source="none", status_channel=bool(adv.status_entries),
                         gps_fix_frames=fixes if fix_seen else None)
        t = np.array(times, dtype=np.int64)
        return timing(info, t.astype(np.float64) / NS_PER_SECOND, t > 0, "adv-utc")
