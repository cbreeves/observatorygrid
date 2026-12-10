# SPDX-License-Identifier: Apache-2.0
"""A minimal XISF 1.0 writer for synthetic test files (T-079), written from the published XISF 1.0
specification (pixinsight.com/doc/docs/XISF-1.0-spec). Our own code: no XISF library is used.

Supports monolithic files with one or more images, attached data blocks, planar pixel storage,
UInt8/UInt16/UInt32/Float32/Float64 samples, Gray and RGB, and the zlib, lz4, lz4hc and zstd codecs
with optional byte shuffling ("+sh").
"""
from __future__ import annotations

import struct
import zlib
from dataclasses import dataclass
from pathlib import Path
from xml.sax.saxutils import quoteattr

import numpy as np

SIGNATURE = b"XISF0100"
SAMPLE_FORMATS = {
    np.dtype(np.uint8): "UInt8",
    np.dtype(np.uint16): "UInt16",
    np.dtype(np.uint32): "UInt32",
    np.dtype(np.float32): "Float32",
    np.dtype(np.float64): "Float64",
}
CODECS = ("zlib", "lz4", "lz4hc", "zstd")
BLOCK_ALIGN = 4096


@dataclass(frozen=True)
class Image:
    """PIXELS is (height, width) for Gray or (channels, height, width) for RGB, row 0 at the top
    (XISF's natural order)."""
    pixels: np.ndarray
    codec: str | None = None  # one of CODECS, or None for uncompressed
    shuffle: bool = False
    image_id: str | None = None

    @property
    def planes(self) -> np.ndarray:
        return self.pixels if self.pixels.ndim == 3 else self.pixels[np.newaxis]


def shuffle_bytes(raw: bytes, item_size: int) -> bytes:
    """XISF byte shuffling: all first bytes of every item, then all second bytes, and so on; a tail
    shorter than one item is kept as it is."""
    n = len(raw) // item_size
    body = np.frombuffer(raw[: n * item_size], dtype=np.uint8).reshape(n, item_size).T.tobytes()
    return body + raw[n * item_size:]


def unshuffle_bytes(raw: bytes, item_size: int) -> bytes:
    n = len(raw) // item_size
    body = np.frombuffer(raw[: n * item_size], dtype=np.uint8).reshape(item_size, n).T.tobytes()
    return body + raw[n * item_size:]


def compress(raw: bytes, codec: str) -> bytes:
    if codec == "zlib":
        return zlib.compress(raw, 6)
    if codec in ("lz4", "lz4hc"):
        import lz4.block  # BSD-3-Clause (analysis/requirements.txt)
        mode = "high_compression" if codec == "lz4hc" else "default"
        return lz4.block.compress(raw, mode=mode, store_size=False)
    if codec == "zstd":
        import zstandard  # BSD-3-Clause (analysis/requirements.txt)
        return zstandard.ZstdCompressor(level=3).compress(raw)
    raise ValueError(f"unknown codec {codec!r}")


def _block(image: Image) -> tuple[bytes, str]:
    """(stored bytes, compression attribute or "")."""
    planes = np.ascontiguousarray(image.planes)
    if planes.dtype not in SAMPLE_FORMATS:
        raise ValueError(f"unsupported sample type {planes.dtype}")
    raw = planes.astype(planes.dtype.newbyteorder("<"), copy=False).tobytes()
    if image.codec is None:
        return raw, ""
    if image.codec not in CODECS:
        raise ValueError(f"unknown codec {image.codec!r}")
    item = planes.dtype.itemsize
    data = shuffle_bytes(raw, item) if image.shuffle and item > 1 else raw
    attr = f"{image.codec}+sh:{len(raw)}:{item}" if image.shuffle and item > 1 else f"{image.codec}:{len(raw)}"
    return compress(data, image.codec), attr


def _header(images: list[Image], blocks: list[tuple[bytes, str]], positions: list[int]) -> bytes:
    parts = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<xisf version="1.0" xmlns="http://www.pixinsight.com/xisf" '
        'xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" '
        'xsi:schemaLocation="http://www.pixinsight.com/xisf http://pixinsight.com/xisf/xisf-1.0.xsd">',
    ]
    for i, (image, (data, compression), pos) in enumerate(zip(images, blocks, positions)):
        planes = image.planes
        channels, height, width = planes.shape
        fmt = SAMPLE_FORMATS[planes.dtype]
        attrs = {
            "geometry": f"{width}:{height}:{channels}",
            "sampleFormat": fmt,
            "colorSpace": "Gray" if channels == 1 else "RGB",
            "location": f"attachment:{pos}:{len(data)}",
        }
        if fmt.startswith("Float"):
            attrs["bounds"] = "0:1"
        if compression:
            attrs["compression"] = compression
        attrs["id"] = image.image_id or f"image{i}"
        parts.append("<Image " + " ".join(f"{k}={quoteattr(v)}" for k, v in attrs.items()) + "/>")
    parts += [
        "<Metadata>",
        '<Property id="XISF:CreationTime" type="TimePoint" value="2026-01-01T00:00:00Z"/>',
        '<Property id="XISF:CreatorApplication" type="String" value="ObservatoryGrid synthetic test writer"/>',
        "</Metadata>",
        "</xisf>",
    ]
    return "\n".join(parts).encode("utf-8")


def write(path: Path, images: list[Image]) -> None:
    """Write a monolithic XISF file holding IMAGES, each in its own attached, 4096-aligned block."""
    if not images:
        raise ValueError("at least one image")
    blocks = [_block(im) for im in images]
    start = BLOCK_ALIGN
    while True:  # positions appear in the header, so grow the first block offset until it fits
        positions, pos = [], start
        for data, _ in blocks:
            positions.append(pos)
            pos += -(-len(data) // BLOCK_ALIGN) * BLOCK_ALIGN
        header = _header(images, blocks, positions)
        if 16 + len(header) <= start:
            break
        start += BLOCK_ALIGN
    out = bytearray(SIGNATURE + struct.pack("<II", len(header), 0) + header)
    for (data, _), pos in zip(blocks, positions):
        out += b"\0" * (pos - len(out))
        out += data
    Path(path).write_bytes(bytes(out))
