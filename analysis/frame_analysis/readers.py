# SPDX-License-Identifier: Apache-2.0
"""Readers (docs/design/frame-analysis.md §3): a file → its frames, each a 2-D pixel array plus the header it
came with (for hints only). Files are untrusted: every reader is bounded (file size, pixel count, layout) and
fails with a ReadFailure carrying a reason code from the results schema, never with an unhandled exception.

This module reads FITS and tile-compressed FITS (`.fz`) with astropy, memory-mapped. Later readers (XISF and
DSLR raw through siril-cli, SER, ADV, AVI, multi-extension FITS and data cubes: T-098) implement the same
Reader protocol and register in READERS; a cube or a multi-extension file yields one Frame per plane or HDU,
each with its own `part` label.
"""
from __future__ import annotations

import warnings
from collections.abc import Iterator, Mapping
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Protocol

import numpy as np

# A frame larger than this is not read (60 MP sensors are common; 150 MP leaves room for mosaics while keeping a
# float32 copy and the star detector's temporaries well inside the task's 8 GB).
MAX_PIXELS = 150_000_000
# The design's per-file limit (§3): bigger files are skipped before download.
MAX_FILE_BYTES = 40 * 10**9

# FITS HDUs examined at most (astropy reads them lazily, one at a time).
MAX_HDUS = 16

FITS_EXTENSIONS = (".fits.fz", ".fit.fz", ".fts.fz", ".fits", ".fit", ".fts", ".fz")
LATER_EXTENSIONS = (".xisf", ".ser", ".adv", ".avi", ".cr2", ".cr3", ".nef", ".arw", ".dng", ".orf", ".raf")
TEXT_EXTENSIONS = (".csv", ".txt", ".log")
FITS_BLOCK = 2880


class ReadFailure(Exception):
    """A file or frame that cannot be analyzed; `code` is one of the schema's ROW_REASON_CODES."""

    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code
        self.message = message


@dataclass
class Frame:
    """One image to analyze."""
    pixels: np.ndarray  # (height, width) float32; non-finite samples are NaN
    sample_type: str  # the stored type after BZERO/BSCALE, e.g. "uint16"
    saturation: float  # ADU at which the sensor (or the file's range) clips
    header: Mapping[str, Any] = field(default_factory=dict)  # hints only, never results
    part: str | None = None  # HDU or plane label for multi-image files (T-098)

    @property
    def height(self) -> int:
        return int(self.pixels.shape[0])

    @property
    def width(self) -> int:
        return int(self.pixels.shape[1])


class Reader(Protocol):
    extensions: tuple[str, ...]

    def frames(self, path: Path) -> Iterator[Frame]:
        """The file's frames; raises ReadFailure for the whole file, or yields until a bad frame raises."""
        ...


SAMPLE_TYPES = {"uint8", "int8", "uint16", "int16", "uint32", "int32", "uint64", "int64", "float32", "float64"}
_BITPIX = {8, 16, 32, 64, -32, -64}


def saturation_of(data: np.ndarray) -> float:
    """Integer data clips at its type's maximum; float data is taken as normalized (1.0) when it stays at or below
    1, else as clipping at its own maximum."""
    if data.dtype.kind in "ui":
        return float(np.iinfo(data.dtype).max)
    finite = data[np.isfinite(data)]
    peak = float(finite.max()) if finite.size else 1.0
    return 1.0 if peak <= 1.0 else peak


def to_frame(data: np.ndarray, header: Mapping[str, Any], part: str | None = None) -> Frame:
    """Validates a 2-D array and makes the Frame (float32 copy, NaN for non-finite samples)."""
    if data.ndim != 2:
        raise ReadFailure("unsupported-layout", "Only two-dimensional images are analyzed in this version.")
    h, w = data.shape
    if h < 1 or w < 1:
        raise ReadFailure("empty", "The image has no pixels.")
    if h * w > MAX_PIXELS:
        raise ReadFailure("too-large", f"The image has more than {MAX_PIXELS // 1_000_000} million pixels.")
    sample_type = data.dtype.name
    if sample_type not in SAMPLE_TYPES:
        raise ReadFailure("unreadable", "The image's sample type is not supported.")
    saturation = saturation_of(data)
    pixels = np.array(data, dtype=np.float32)  # always a copy: the source may be a memory map that is closed next
    if data.dtype.kind == "f":
        pixels = np.where(np.isfinite(pixels), pixels, np.float32(np.nan))
    if not np.isfinite(pixels).any():
        raise ReadFailure("empty", "The image has no finite pixel values.")
    return Frame(pixels=pixels, sample_type=sample_type, saturation=saturation, header=dict(header), part=part)


class FitsReader:
    """FITS and tile-compressed FITS: the one image HDU of the file (primary, or the compressed extension)."""
    extensions = FITS_EXTENSIONS

    def frames(self, path: Path) -> Iterator[Frame]:
        from astropy.io import fits  # imported here so tools that only list readers stay light

        size = path.stat().st_size
        if size > MAX_FILE_BYTES:
            raise ReadFailure("too-large", "The file is larger than 40 GB.")
        with open(path, "rb") as f:
            head = f.read(FITS_BLOCK)
        if not head.startswith(b"SIMPLE  ="):
            raise ReadFailure("not-fits", "The file does not start like a FITS file.")
        if len(head) < FITS_BLOCK:
            raise ReadFailure("truncated", "The file is shorter than one FITS header block.")
        # The frame is built (a float32 copy) and the file closed before it is yielded, so neither the open file
        # nor the warnings filter outlives this block.
        with warnings.catch_warnings(), open(path, "rb") as fh:
            warnings.simplefilter("ignore")  # astropy warns on non-standard headers; we judge the data ourselves
            try:
                hdul = fits.open(fh, memmap=True, mode="readonly", lazy_load_hdus=True,
                                 output_verify="silentfix", ignore_missing_end=True, do_not_scale_image_data=True)
            except (OSError, ValueError, TypeError, IndexError, KeyError) as err:
                raise ReadFailure(_open_code(err), "The FITS structure could not be read.") from None
            try:
                frame = self._frame(hdul, size)
            except (OSError, ValueError, TypeError, IndexError, KeyError, AttributeError, OverflowError):
                # astropy parses cards lazily: a damaged card raises when it is first read
                raise ReadFailure("unreadable", "The FITS header could not be read.") from None
            finally:
                hdul.close()
        yield frame

    def _frame(self, hdul: Any, size: int) -> Frame:
        from astropy.io import fits

        images = []
        for i in range(MAX_HDUS + 1):
            try:
                hdu = hdul[i]  # lazy: HDUs are parsed one at a time, so a damaged file can't run on unbounded
            except IndexError:
                break
            if i == MAX_HDUS:
                raise ReadFailure("unsupported-layout", f"The FITS file has more than {MAX_HDUS} parts.")
            if not isinstance(hdu, (fits.PrimaryHDU, fits.ImageHDU, fits.CompImageHDU)):
                continue
            hdr = hdu.header
            naxis = _int(hdr.get("NAXIS", 0))  # a CompImageHDU's header is the image's (NAXIS, not ZNAXIS)
            if naxis and naxis > 0:
                images.append((i, hdu))
        if not images:
            raise ReadFailure("unsupported-layout", "The FITS file holds no image.")
        if len(images) > 1:
            raise ReadFailure("unsupported-layout", "Files with several images are analyzed in a later version.")
        index, hdu = images[0]
        compressed = isinstance(hdu, fits.CompImageHDU)
        hdr = hdu.header
        bitpix = _int(hdr.get("BITPIX"))
        naxis = _int(hdr.get("NAXIS"))
        dims = [_int(hdr.get(f"NAXIS{k}")) for k in range(1, (naxis or 0) + 1)]
        if bitpix not in _BITPIX or naxis is None or any(d is None or d < 0 for d in dims):
            raise ReadFailure("unreadable", "The FITS header's image description is not valid.")
        if naxis > 2 and any(d != 1 for d in dims[2:]):
            raise ReadFailure("unsupported-layout", "Data cubes are analyzed in a later version.")
        if naxis < 2:
            raise ReadFailure("unsupported-layout", "The FITS image is not two-dimensional.")
        w, h = dims[0], dims[1]
        if w == 0 or h == 0:
            raise ReadFailure("empty", "The image has no pixels.")
        if w * h > MAX_PIXELS:
            raise ReadFailure("too-large", f"The image has more than {MAX_PIXELS // 1_000_000} million pixels.")
        if not compressed:
            need = hdul.fileinfo(index)["datLoc"] + w * h * abs(bitpix) // 8
            if need > size:
                raise ReadFailure("truncated", "The file ends before the image data does.")
        try:
            data = _scaled(hdu.data, hdr)
        except (OSError, ValueError, TypeError, IndexError, KeyError, MemoryError, ZeroDivisionError):
            raise ReadFailure("unreadable", "The image data could not be decoded.") from None
        if data is None:
            raise ReadFailure("empty", "The image has no pixels.")
        data = np.asarray(data)
        if data.ndim > 2:
            data = data.reshape(data.shape[-2:])
        # The header is passed on for hints; the compressed HDU's header already holds the image keywords.
        return to_frame(data, _header_dict(hdr), part=None)


def _scaled(raw: np.ndarray | None, hdr: Any) -> np.ndarray | None:
    """FITS BZERO/BSCALE/BLANK applied to memory-mapped raw data (astropy can't scale a memory map): the
    unsigned conventions (BZERO 2^(n-1), BSCALE 1) give unsigned integers, other scalings float."""
    if raw is None:
        return None
    raw = np.asarray(raw)
    bzero, bscale = hdr.get("BZERO", 0), hdr.get("BSCALE", 1)
    if not isinstance(bzero, (int, float)) or isinstance(bzero, bool) or not np.isfinite(bzero):
        raise ValueError("bad BZERO")
    if not isinstance(bscale, (int, float)) or isinstance(bscale, bool) or not np.isfinite(bscale) or bscale == 0:
        raise ValueError("bad BSCALE")
    blank = hdr.get("BLANK") if raw.dtype.kind in "ui" else None
    if bzero == 0 and bscale == 1 and blank is None:
        return raw.astype(raw.dtype.newbyteorder("="), copy=False)
    if bscale == 1 and blank is None and raw.dtype.kind == "i" and bzero == 2 ** (raw.dtype.itemsize * 8 - 1):
        # Flipping the sign bit of the unsigned view adds 2^(n-1) modulo 2^n: exactly the FITS convention.
        bits = raw.dtype.itemsize * 8
        unsigned = raw.view(raw.dtype.byteorder.replace("=", "") + f"u{raw.dtype.itemsize}")
        return (unsigned ^ unsigned.dtype.type(1 << (bits - 1))).astype(f"=u{raw.dtype.itemsize}")
    if bscale == 1 and blank is None and raw.dtype == np.uint8 and bzero == -128:
        return (raw.astype(np.int16) - 128).astype(np.int8)
    out = raw.astype(np.float64) * float(bscale) + float(bzero)
    if isinstance(blank, (int, np.integer)) and not isinstance(blank, bool):
        out[raw == blank] = np.nan
    return out


def _header_dict(hdr: Any) -> dict[str, Any]:
    """The header's readable cards (a damaged card is left out: headers are only hints)."""
    out: dict[str, Any] = {}
    for card in hdr.cards:
        try:
            key, value = card.keyword, card.value
        except (ValueError, TypeError, KeyError, IndexError, AttributeError):
            continue
        if key and key not in out and isinstance(value, (str, int, float, bool)):
            out[key] = value
    return out


def _open_code(err: Exception) -> str:
    text = str(err).lower()
    if "truncat" in text or "end of file" in text or "empty or corrupt" in text:
        return "truncated"
    return "unreadable"


def _int(v: Any) -> int | None:
    if isinstance(v, bool):
        return None
    if isinstance(v, (int, np.integer)):
        return int(v)
    return None


READERS: tuple[Reader, ...] = (FitsReader(),)


def reader_for(name: str) -> Reader:
    """The reader for a file name; ReadFailure("unsupported-format") when there is none (yet)."""
    lower = name.lower()
    for reader in READERS:
        if any(lower.endswith(ext) for ext in reader.extensions):
            return reader
    if lower.endswith(TEXT_EXTENSIONS):
        raise ReadFailure("unsupported-format", "Text files are kept but not analyzed.")
    if lower.endswith(LATER_EXTENSIONS):
        raise ReadFailure("unsupported-format", "This file format is not analyzed yet.")
    raise ReadFailure("unsupported-format", "This file type is not analyzed.")


def read_frames(path: Path, name: str | None = None) -> Iterator[Frame]:
    """The frames of PATH (its reader chosen by NAME, default the path's name)."""
    yield from reader_for(name or path.name).frames(path)
