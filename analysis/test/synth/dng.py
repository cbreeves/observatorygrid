# SPDX-License-Identifier: Apache-2.0
"""A minimal DNG writer for a synthetic DSLR raw test file (T-079): one uncompressed 16-bit CFA
image in IFD 0, written from the TIFF 6.0 and DNG 1.4 specifications. Our own code and our own
synthetic pixels, so the file has no third-party rights (LICENSING.md: never commit observations).
"""
from __future__ import annotations

import struct
from pathlib import Path

import numpy as np

# TIFF field types
BYTE, ASCII, SHORT, LONG, RATIONAL, SRATIONAL = 1, 2, 3, 4, 5, 10
CFA_COLORS = {"R": 0, "G": 1, "B": 2}


def _rational(values: list[float], signed: bool = False, den: int = 10000) -> bytes:
    fmt = "<ii" if signed else "<II"
    return b"".join(struct.pack(fmt, round(v * den), den) for v in values)


def write(path: Path, cfa: np.ndarray, pattern: str = "RGGB", white_level: int = 65535) -> None:
    """Write CFA (height, width) uint16, row 0 at the top, as a DNG with the 2×2 PATTERN."""
    if cfa.dtype != np.uint16 or cfa.ndim != 2:
        raise ValueError("cfa must be a 2-D uint16 array")
    if sorted(pattern) != sorted("RGGB") or len(pattern) != 4:
        raise ValueError("pattern must be a 2x2 Bayer pattern such as RGGB")
    height, width = cfa.shape
    pixels = cfa.astype("<u2").tobytes()

    # (tag, type, count, payload bytes); payloads over 4 bytes go after the IFD.
    def short(*v: int) -> bytes:
        return struct.pack(f"<{len(v)}H", *v)

    def long(*v: int) -> bytes:
        return struct.pack(f"<{len(v)}I", *v)

    def ascii(s: str) -> bytes:
        return s.encode("ascii") + b"\0"

    identity = [1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0]
    entries = [
        (254, LONG, 1, long(0)),                         # NewSubfileType: main image
        (256, LONG, 1, long(width)),                     # ImageWidth
        (257, LONG, 1, long(height)),                    # ImageLength
        (258, SHORT, 1, short(16)),                      # BitsPerSample
        (259, SHORT, 1, short(1)),                       # Compression: none
        (262, SHORT, 1, short(32803)),                   # PhotometricInterpretation: CFA
        (271, ASCII, None, ascii("ObservatoryGrid")),    # Make
        (272, ASCII, None, ascii("Synthetic CFA")),      # Model
        (273, LONG, 1, long(0)),                         # StripOffsets (patched below)
        (274, SHORT, 1, short(1)),                       # Orientation: top-left
        (277, SHORT, 1, short(1)),                       # SamplesPerPixel
        (278, LONG, 1, long(height)),                    # RowsPerStrip
        (279, LONG, 1, long(len(pixels))),               # StripByteCounts
        (284, SHORT, 1, short(1)),                       # PlanarConfiguration: chunky
        (33421, SHORT, 2, short(2, 2)),                  # CFARepeatPatternDim
        (33422, BYTE, 4, bytes(CFA_COLORS[c] for c in pattern)),  # CFAPattern
        (50706, BYTE, 4, bytes([1, 4, 0, 0])),           # DNGVersion
        (50707, BYTE, 4, bytes([1, 1, 0, 0])),           # DNGBackwardVersion
        (50708, ASCII, None, ascii("ObservatoryGrid Synthetic CFA")),  # UniqueCameraModel
        (50714, LONG, 1, long(0)),                       # BlackLevel
        (50717, LONG, 1, long(white_level)),             # WhiteLevel
        (50721, SRATIONAL, 9, _rational(identity, signed=True)),  # ColorMatrix1
        (50728, RATIONAL, 3, _rational([1.0, 1.0, 1.0])),         # AsShotNeutral
        (50778, SHORT, 1, short(21)),                    # CalibrationIlluminant1: D65
    ]
    entries = [(t, ty, len(p) if c is None else c, p) for t, ty, c, p in entries]

    ifd_offset = 8
    ifd_size = 2 + 12 * len(entries) + 4
    extra_offset = ifd_offset + ifd_size
    extra = bytearray()
    placed = []
    for tag, typ, count, payload in entries:
        if len(payload) <= 4:
            placed.append((tag, typ, count, payload.ljust(4, b"\0")))
        else:
            if (extra_offset + len(extra)) % 2:
                extra += b"\0"  # TIFF values start on a word boundary
            placed.append((tag, typ, count, struct.pack("<I", extra_offset + len(extra))))
            extra += payload
    pixel_offset = extra_offset + len(extra)
    pixel_offset += -pixel_offset % 16
    placed = [(t, ty, c, struct.pack("<I", pixel_offset) if t == 273 else v) for t, ty, c, v in placed]

    out = bytearray(b"II*\0" + struct.pack("<I", ifd_offset))
    out += struct.pack("<H", len(placed))
    for tag, typ, count, value in placed:
        out += struct.pack("<HHI", tag, typ, count) + value
    out += struct.pack("<I", 0)  # no next IFD
    out += extra
    out += b"\0" * (pixel_offset - len(out))
    out += pixels
    Path(path).write_bytes(bytes(out))
