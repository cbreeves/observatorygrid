# SPDX-License-Identifier: Apache-2.0
"""A minimal SER writer for synthetic test videos (T-098), from the SER format description (frame_analysis.ser):
the 178-byte header, the frames, and an optional trailer of UTC timestamps in .NET ticks."""
from __future__ import annotations

import struct
from pathlib import Path

import numpy as np

COLOR_IDS = {"mono": 0, "RGGB": 8, "GRBG": 9, "GBRG": 10, "BGGR": 11, "CYYM": 16, "RGB": 100, "BGR": 101}
TICKS_AT_UNIX_EPOCH = 621_355_968_000_000_000


def ticks(unix_seconds: float) -> int:
    return TICKS_AT_UNIX_EPOCH + round(unix_seconds * 10_000_000)


def write(path: Path, frames: np.ndarray, *, color: str = "mono", depth: int | None = None,
          little_endian_field: int = 1, big_endian_data: bool = False, timestamps: list[int] | None = None,
          declared: int | None = None) -> Path:
    """FRAMES: (n, h, w) for mono/Bayer, (n, h, w, 3) in RGB order for RGB/BGR; uint8 or uint16."""
    n, h, w = frames.shape[:3]
    depth = depth or (8 if frames.dtype == np.uint8 else 16)
    data = frames[..., ::-1] if color == "BGR" else frames
    if frames.dtype == np.uint16:
        data = data.astype(">u2" if big_endian_data else "<u2")
    header = b"LUCAM-RECORDER" + struct.pack("<7i", 0, COLOR_IDS[color], little_endian_field, w, h, depth,
                                             n if declared is None else declared)
    header += b"\0" * 120  # observer, instrument, telescope: left blank
    header += struct.pack("<qq", 0, timestamps[0] if timestamps else 0)
    assert len(header) == 178
    body = np.ascontiguousarray(data).tobytes()
    trailer = struct.pack(f"<{len(timestamps)}q", *timestamps) if timestamps is not None else b""
    Path(path).write_bytes(header + body + trailer)
    return Path(path)
