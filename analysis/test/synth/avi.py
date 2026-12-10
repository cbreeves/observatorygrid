# SPDX-License-Identifier: Apache-2.0
"""A minimal uncompressed AVI (RIFF, OpenDML-free AVI 1.0) writer for synthetic test videos (T-079),
written from Microsoft's AVI RIFF file reference. Two layouts, the ones capture programs commonly
write for planetary and occultation video:
  - "Y800": 8-bit grayscale, rows top-down;
  - "BGR24": BI_RGB 24-bit, rows bottom-up (a positive DIB height), pixels in B, G, R order.
"""
from __future__ import annotations

import struct
from pathlib import Path

import numpy as np


def _chunk(fourcc: bytes, data: bytes) -> bytes:
    return fourcc + struct.pack("<I", len(data)) + data + (b"\0" if len(data) % 2 else b"")


def _list(kind: bytes, body: bytes) -> bytes:
    return b"LIST" + struct.pack("<I", len(body) + 4) + kind + body


def frame_bytes(frame: np.ndarray, layout: str) -> bytes:
    """The stored bytes of one frame: (h, w) uint8 for Y800, (h, w, 3) uint8 RGB for BGR24."""
    if layout == "Y800":
        return np.ascontiguousarray(frame, dtype=np.uint8).tobytes()
    if layout == "BGR24":
        bgr = frame[::-1, :, ::-1]  # bottom-up rows, B G R
        row = bgr.shape[1] * 3
        pad = -row % 4  # DIB rows are padded to 4 bytes
        rows = np.ascontiguousarray(bgr, dtype=np.uint8).reshape(bgr.shape[0], row)
        if pad:
            rows = np.hstack([rows, np.zeros((rows.shape[0], pad), np.uint8)])
        return rows.tobytes()
    raise ValueError(f"unknown layout {layout!r}")


def write(path: Path, frames: np.ndarray, layout: str = "Y800", fps: int = 25) -> None:
    """Write FRAMES ((n, h, w) for Y800, (n, h, w, 3) RGB for BGR24, uint8) as an AVI."""
    n, height, width = frames.shape[:3]
    stored = [frame_bytes(f, layout) for f in frames]
    size = len(stored[0])
    if layout == "Y800":
        bit_count, compression, handler = 8, b"Y800", b"Y800"
    else:
        bit_count, compression, handler = 24, b"\0\0\0\0", b"\0\0\0\0"

    avih = struct.pack("<10I4I", 1_000_000 // fps, size * fps, 0, 0x10, n, 0, 1, size, width, height,
                       0, 0, 0, 0)  # AVIF_HASINDEX
    strh = (b"vids" + handler + struct.pack("<IHHI", 0, 0, 0, 0)
            + struct.pack("<7I", 1, fps, 0, n, size, 0xFFFFFFFF, 0)
            + struct.pack("<4h", 0, 0, width, height))
    strf = struct.pack("<IiiHH4sIiiII", 40, width, height, 1, bit_count, compression, size, 0, 0, 0, 0)
    hdrl = _list(b"hdrl", _chunk(b"avih", avih) + _list(b"strl", _chunk(b"strh", strh) + _chunk(b"strf", strf)))

    movi_body = bytearray()
    index = bytearray()
    for data in stored:
        index += b"00db" + struct.pack("<III", 0x10, 4 + len(movi_body), len(data))  # AVIIF_KEYFRAME
        movi_body += _chunk(b"00db", data)
    movi = _list(b"movi", bytes(movi_body))
    body = b"AVI " + hdrl + movi + _chunk(b"idx1", bytes(index))
    Path(path).write_bytes(b"RIFF" + struct.pack("<I", len(body)) + body)
