# SPDX-License-Identifier: Apache-2.0
"""A minimal ADV version 2 writer for synthetic test videos (T-098), written from "FSTS and ADV File Formats,
Version 2.1 Specification" (ADV Standard Working Group, 2020; frame_analysis.adv lists the tables): the header,
MAIN and CALIBRATION streams, IMAGE and STATUS sections, a system metadata table, the frames and the index.
Uncompressed layouts only: FULL-IMAGE-RAW 8/16 bit, 12BIT-IMAGE-PACKED, 8BIT-COLOR-IMAGE."""
from __future__ import annotations

import struct
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np

EPOCH_2010_UNIX = 1262304000  # 2010-01-01T00:00:00Z
FRAME_MAGIC = struct.pack("<I", 0xEE0122FF)
STATUS_ENTRIES = [("Gain", 4), ("SystemTime", 3), ("TrackedSatellites", 0), ("SatelliteFixStatus", 0),
                  ("Error", 5)]


def utf8(s: str) -> bytes:
    b = s.encode("utf-8")
    return struct.pack("<H", len(b)) + b


def tags(d: dict[str, str]) -> bytes:
    return struct.pack("<B", len(d)) + b"".join(utf8(k) + utf8(v) for k, v in d.items())


def pack12(values: np.ndarray) -> bytes:
    v = values.astype(np.uint16).ravel()
    if v.size % 2:
        v = np.concatenate([v, [0]])
    a, b = v[0::2], v[1::2]
    out = np.empty((a.size, 3), np.uint8)
    out[:, 0] = a >> 4
    out[:, 1] = ((a & 0x0F) << 4) | (b >> 8)
    out[:, 2] = b & 0xFF
    return out.tobytes()


@dataclass
class AdvVideo:
    frames: np.ndarray  # (n, h, w) or (n, h, w, 3) RGB
    layout: str = "FULL-IMAGE-RAW"  # or 12BIT-IMAGE-PACKED, 8BIT-COLOR-IMAGE
    bpp: int = 16  # layout bits per pixel
    camera_bpp: int = 16
    utc_seconds: list[float] | None = None  # per frame, since 1970; None → 0 (no time)
    gps_fix: list[int] | None = None  # SatelliteFixStatus per frame; None → not recorded
    bayer: str | None = None  # IMAGE-BAYER-PATTERN
    big_endian: bool = False
    compression: str = "UNCOMPRESSED"
    max_pixel_value: int | None = None
    with_index: bool = True
    calibration_frames: int = 0
    metadata: dict[str, str] = field(default_factory=lambda: {"RECORDER-SOFTWARE": "synthetic",
                                                              "LATITUDE": "12.5", "LONGITUDE": "-45.25"})

    def pixels(self, frame: np.ndarray) -> bytes:
        if self.layout == "12BIT-IMAGE-PACKED":
            return pack12(frame)
        if self.layout == "8BIT-COLOR-IMAGE":
            data = frame[..., ::-1] if self.bayer == "BGR" else frame
            return np.ascontiguousarray(data, dtype=np.uint8).tobytes()
        if self.bpp == 8:
            return np.ascontiguousarray(frame, dtype=np.uint8).tobytes()
        return np.ascontiguousarray(frame, dtype=">u2" if self.big_endian else "<u2").tobytes()

    def status(self, i: int) -> bytes:
        utc = 0
        if self.utc_seconds is not None:
            utc = round((self.utc_seconds[i] - EPOCH_2010_UNIX) * 1e9)
        entries = [(0, struct.pack("<f", 1.5)), (1, struct.pack("<q", 123456789)), (2, struct.pack("<b", 7))]
        if self.gps_fix is not None:
            entries.append((3, struct.pack("<b", self.gps_fix[i])))
        entries.append((4, utf8("ok")))
        body = struct.pack("<QIB", utc, 40_000_000, len(entries)) + b"".join(struct.pack("<B", k) + v
                                                                             for k, v in entries)
        return struct.pack("<I", len(body)) + body

    def frame(self, stream: int, i: int, image: np.ndarray) -> bytes:
        img = struct.pack("<BB", 1, 0) + self.pixels(image)
        return (FRAME_MAGIC + struct.pack("<Bqq", stream, 1000 * i, 1000 * i + 900) + struct.pack("<I", len(img))
                + img + self.status(i))

    def write(self, path: Path) -> Path:
        n = len(self.frames)
        h, w = self.frames.shape[1:3]
        image_tags = {"IMAGE-BYTE-ORDER": "BIG-ENDIAN" if self.big_endian else "LITTLE-ENDIAN"}
        if self.bayer:
            image_tags["IMAGE-BAYER-PATTERN"] = self.bayer
        if self.max_pixel_value is not None:
            image_tags["IMAGE-MAX-PIXEL-VALUE"] = str(self.max_pixel_value)
        layout = struct.pack("<BBB", 1, 2, self.bpp) + tags({"DATA-LAYOUT": self.layout,
                                                              "SECTION-DATA-COMPRESSION": self.compression})
        image_cfg = struct.pack("<BIIBB", 2, w, h, self.camera_bpp, 1) + layout + tags(image_tags)
        status_cfg = struct.pack("<BQB", 2, 1_000_000, len(STATUS_ENTRIES)) + b"".join(
            utf8(name) + struct.pack("<B", t) for name, t in STATUS_ENTRIES)

        def streams_and_sections(image_at: int, status_at: int) -> bytes:
            out = struct.pack("<B", 2)
            for name, count in (("MAIN", n), ("CALIBRATION", self.calibration_frames)):
                out += utf8(name) + struct.pack("<IQIQ", count, 10_000_000, 10, 0)
            out += struct.pack("<B", 2) + utf8("IMAGE") + struct.pack("<Q", image_at) + utf8("STATUS") + \
                struct.pack("<Q", status_at)
            return out

        defs_len = len(streams_and_sections(0, 0))
        image_at = 0x21 + defs_len
        status_at = image_at + len(image_cfg)
        sysmeta_at = status_at + len(status_cfg)
        sysmeta = struct.pack("<I", len(self.metadata)) + b"".join(utf8(k) + utf8(v) for k, v in self.metadata.items())
        body = bytearray()
        pos = sysmeta_at + len(sysmeta)
        main_offsets, cal_offsets = [], []
        for i in range(n):
            if i < self.calibration_frames:
                cal = self.frame(1, i, np.zeros_like(self.frames[0]))
                cal_offsets.append((pos + len(body), len(cal) - 4))
                body += cal
            f = self.frame(0, i, self.frames[i])
            main_offsets.append((pos + len(body), len(f) - 4))
            body += f
        index_at = pos + len(body)
        index = b""
        if self.with_index:
            blocks = []
            for offs in (main_offsets, cal_offsets):
                blocks.append(struct.pack("<I", len(offs)) + b"".join(struct.pack("<QQI", 1000 * k, o, ln)
                                                                      for k, (o, ln) in enumerate(offs)))
            head_len = 1 + 4 * len(blocks)
            index = struct.pack("<B", len(blocks)) + struct.pack("<II", head_len, head_len + len(blocks[0])) + \
                b"".join(blocks)
        user_at = index_at + len(index)
        user = struct.pack("<I", 0)
        header = struct.pack("<IBIQQQ", 0x46545346, 2, 0, index_at if self.with_index else 0, sysmeta_at, user_at)
        out = header + streams_and_sections(image_at, status_at) + image_cfg + status_cfg + sysmeta + bytes(body) + \
            index + user
        Path(path).write_bytes(out)
        return Path(path)
