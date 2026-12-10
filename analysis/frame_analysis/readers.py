# SPDX-License-Identifier: Apache-2.0
"""Readers (docs/design/frame-analysis.md §3): a file → its images, each a pixel array plus the header it came with
(for hints only). Files are untrusted: every reader is bounded (file size, pixel count, layout) and fails with a
ReadFailure carrying a reason code from the results schema, never with an unhandled exception.

| Input | Reader |
| --- | --- |
| FITS, `.fz`, multi-extension FITS, cubes | `FitsReader` (astropy, memory-mapped): one Frame per image HDU, and per plane of a cube |
| XISF, DSLR raw | `convert.SirilReader`: siril-cli → a temporary FITS in the scratch directory, read here, deleted |
| SER | `ser.SerReader` (our own) |
| ADV v2 | `adv.AdvReader` (our own, from the ADV 2.1 specification) |
| AVI | `convert.AviReader`: ffprobe + ffmpeg, raw frames on a pipe |

Images: a 2-D array (mono, or a colour-filter mosaic with `color == "cfa"`), or three planes (3, h, w) with
`color == "rgb"` (a FITS cube with NAXIS3 = 3 is taken as RGB, as stacking programs write colour images; every other
cube is analyzed plane by plane). Videos (SER, ADV, AVI) are a `Video`: sampled frames plus timing (design §3).
"""
from __future__ import annotations

import contextlib
import re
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

# FITS HDUs examined at most (astropy reads them lazily, one at a time); mosaic cameras write up to a few dozen.
MAX_HDUS = 64
# Images (HDUs × planes) analyzed at most per file; a longer cube is cut off with a row saying so.
MAX_IMAGES = 1000
# A tile-compressed cube is decompressed whole by astropy, so its total pixels are bounded like one frame.
MAX_COMPRESSED_CUBE_PIXELS = MAX_PIXELS

FITS_EXTENSIONS = (".fits.fz", ".fit.fz", ".fts.fz", ".fits", ".fit", ".fts", ".fz")
RAW_EXTENSIONS = (".cr2", ".cr3", ".nef", ".arw", ".dng", ".orf", ".raf")
TEXT_EXTENSIONS = (".csv", ".txt", ".log")
FITS_BLOCK = 2880

# Colour-filter patterns: four of R, G, B (Bayer) or C, M, Y, G, W (other mosaics), top-left first, row by row.
CFA_PATTERN = re.compile(r"^[RGBCMYW]{4}$")


class ReadFailure(Exception):
    """A file or frame that cannot be analyzed; `code` is one of the schema's ROW_REASON_CODES."""

    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code
        self.message = message


@dataclass
class Frame:
    """One image to analyze."""
    pixels: np.ndarray  # (height, width), or (3, height, width) for RGB; float32, non-finite samples are NaN
    sample_type: str  # the stored type after BZERO/BSCALE, e.g. "uint16"
    saturation: float  # ADU at which the sensor (or the file's range) clips
    header: Mapping[str, Any] = field(default_factory=dict)  # hints only, never results
    part: str | None = None  # HDU or plane label for multi-image files
    index: int | None = None  # 0-based position among the file's images; None for single-image files
    color: str = "mono"  # "mono", "cfa" or "rgb"
    cfa_pattern: str | None = None  # the mosaic's 2×2 pattern in the stored row order (row 0 first)
    color_method: str = "none"  # how `color` was decided (the schema's COLOR_METHODS)
    format: str = "fits"  # the schema's ANALYSIS_FORMATS
    conversion: str | None = None  # "siril-cli", "ffmpeg" or None
    video_frame: int | None = None  # a video frame's 0-based number in the file (photometry's time lookup)

    @property
    def height(self) -> int:
        return int(self.pixels.shape[-2])

    @property
    def width(self) -> int:
        return int(self.pixels.shape[-1])


@dataclass
class VideoInfo:
    """A video's timing and counts (the schema's VideoStats, less the sampling fields analyze adds)."""
    frames: int
    frames_from_header: int | None
    timestamps: str  # "present", "partial", "none", "invalid"
    time_source: str  # "ser-trailer", "adv-utc", "none"
    frame_rate_from_timestamps: float | None = None
    frame_rate_from_header: float | None = None
    duration_seconds: float | None = None
    status_channel: bool | None = None
    gps_fix_frames: int | None = None


class Video(Protocol):
    """A video file: `samples()` yields every `sample_every`th frame (the first included; at most `max_samples`),
    and `info()` is complete once `samples()` is exhausted."""
    sample_every: int

    def samples(self) -> Iterator[Frame]: ...

    def info(self) -> VideoInfo: ...


@dataclass(frozen=True)
class ReadOptions:
    """What readers need besides the file: a scratch directory for conversions, the converters, video sampling."""
    scratch: Path | None = None
    converters: Any = None  # convert.Converters (None: the defaults); typed loosely to avoid an import cycle
    sample_every: int = 100  # design §3: every 100th frame of a video
    max_samples: int = 50  # …at most this many (the step grows for long videos)


def sample_step(frames: int | None, options: ReadOptions) -> int:
    """Every Nth frame: options.sample_every, larger when that would give more than options.max_samples frames."""
    step = max(1, options.sample_every)
    if frames and frames > 0:
        step = max(step, -(-frames // max(1, options.max_samples)))
    return step


def timing(info: VideoInfo, seconds: np.ndarray, valid: np.ndarray, source: str) -> VideoInfo:
    """Fills INFO's timing from per-frame times (SECONDS, with VALID marking frames that have one): "present" when
    every frame has a time, "partial" when some do, "invalid" when they go backwards, "none" when none do; the frame
    rate is 1 ÷ the median positive interval and the duration first to last."""
    if not valid.any():
        info.timestamps, info.time_source = "none", "none"
        return info
    info.time_source = source
    t = seconds[valid]
    steps = np.diff(t)
    if (steps < 0).any():
        info.timestamps = "invalid"
        return info
    info.timestamps = "present" if valid.all() else "partial"
    if t.size >= 2:
        info.duration_seconds = float(t[-1] - t[0])
        positive = steps[steps > 0]
        if positive.size:
            info.frame_rate_from_timestamps = float(1.0 / np.median(positive))
    return info


class Reader(Protocol):
    extensions: tuple[str, ...]

    def frames(self, path: Path, options: ReadOptions | None = None) -> Iterator[Frame]:
        """The file's images; raises ReadFailure for the whole file, or yields until a bad image raises."""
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


def to_frame(data: np.ndarray, header: Mapping[str, Any], part: str | None = None, *, index: int | None = None,
             color: str = "mono", saturation: float | None = None, **extra: Any) -> Frame:
    """Validates an image (2-D, or (3, h, w) for RGB) and makes the Frame (float32 copy, NaN for non-finite)."""
    if color == "rgb":
        if data.ndim != 3 or data.shape[0] != 3:
            raise ReadFailure("unsupported-layout", "A colour image must have three planes.")
    elif data.ndim != 2:
        raise ReadFailure("unsupported-layout", "The image is not two-dimensional.")
    h, w = data.shape[-2:]
    if h < 1 or w < 1:
        raise ReadFailure("empty", "The image has no pixels.")
    if h * w > MAX_PIXELS:
        raise ReadFailure("too-large", f"The image has more than {MAX_PIXELS // 1_000_000} million pixels.")
    sample_type = data.dtype.name
    if sample_type not in SAMPLE_TYPES:
        raise ReadFailure("unreadable", "The image's sample type is not supported.")
    sat = saturation_of(data) if saturation is None else float(saturation)
    pixels = np.array(data, dtype=np.float32)  # always a copy: the source may be a memory map that is closed next
    if data.dtype.kind == "f":
        pixels = np.where(np.isfinite(pixels), pixels, np.float32(np.nan))
    if not np.isfinite(pixels).any():
        raise ReadFailure("empty", "The image has no finite pixel values.")
    return Frame(pixels=pixels, sample_type=sample_type, saturation=sat, header=dict(header), part=part, index=index,
                 color=color, **extra)


def stored_pattern(pattern: str, height: int, header: Mapping[str, Any]) -> str:
    """BAYERPAT applies to the image read top-down (as Siril and most capture programs write it); with
    ROWORDER = 'BOTTOM-UP' the stored rows are reversed, which swaps the pattern's rows when the height is even.
    XBAYROFF/YBAYROFF (0 or 1) shift the pattern."""
    grid = [[pattern[0], pattern[1]], [pattern[2], pattern[3]]]
    xoff, yoff = (_int(header.get(k)) or 0 for k in ("XBAYROFF", "YBAYROFF"))
    if yoff % 2:
        grid = [grid[1], grid[0]]
    if xoff % 2:
        grid = [[r[1], r[0]] for r in grid]
    if str(header.get("ROWORDER", "")).strip().upper() == "BOTTOM-UP" and height % 2 == 0:
        grid = [grid[1], grid[0]]
    return "".join(grid[0] + grid[1])


def bayer_hint(header: Mapping[str, Any]) -> str | None:
    value = header.get("BAYERPAT")
    if not isinstance(value, str):
        return None
    v = value.strip().upper()
    return v if CFA_PATTERN.match(v) else None


@dataclass
class _Image:
    hdu_index: int
    hdu: Any
    planes: int  # 1 for a 2-D image, NAXIS3 for a cube
    rgb: bool


class FitsReader:
    """FITS and tile-compressed FITS: every image HDU; a cube's planes (NAXIS3) one by one, three planes as RGB."""
    extensions = FITS_EXTENSIONS

    def __init__(self, *, format: str = "fits", conversion: str | None = None, cfa_from_conversion: bool = False):
        self.format = format
        self.conversion = conversion
        self.cfa_from_conversion = cfa_from_conversion

    def frames(self, path: Path, options: ReadOptions | None = None) -> Iterator[Frame]:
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
        # astropy warns on non-standard headers; we judge the data ourselves. The filter is set around each astropy
        # call, not across the yields, so the caller's own warnings are untouched.
        with open(path, "rb") as fh:
            try:
                with _quiet():
                    hdul = fits.open(fh, memmap=True, mode="readonly", lazy_load_hdus=True,
                                     output_verify="silentfix", ignore_missing_end=True,
                                     do_not_scale_image_data=True)
            except (OSError, ValueError, TypeError, IndexError, KeyError) as err:
                raise ReadFailure(_open_code(err), "The FITS structure could not be read.") from None
            try:
                try:
                    with _quiet():
                        images = self._images(hdul, size)
                except (OSError, ValueError, TypeError, IndexError, KeyError, AttributeError, OverflowError):
                    # astropy parses cards lazily: a damaged card raises when it is first read
                    raise ReadFailure("unreadable", "The FITS header could not be read.") from None
                total = sum(1 if im.rgb else im.planes for im in images)
                single = total == 1
                n = 0
                for im in images:
                    for plane in range(1 if im.rgb else im.planes):
                        if n >= MAX_IMAGES:
                            raise ReadFailure("unsupported-layout",
                                              f"Only the first {MAX_IMAGES} images of a file are analyzed.")
                        part = None if single else _part_label(im, plane, len(images) > 1)
                        try:
                            with _quiet():
                                frame = self._frame(im, plane, part, None if single else n)
                        except (OSError, ValueError, TypeError, IndexError, KeyError, AttributeError,
                                OverflowError, MemoryError, ZeroDivisionError):
                            raise ReadFailure("unreadable", "The image data could not be decoded.") from None
                        n += 1
                        yield frame
            finally:
                hdul.close()

    def _images(self, hdul: Any, size: int) -> list[_Image]:
        from astropy.io import fits

        images: list[_Image] = []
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
            if not naxis or naxis <= 0:
                continue
            images.append(self._describe(hdul, i, hdu, size))
        if not images:
            raise ReadFailure("unsupported-layout", "The FITS file holds no image.")
        return images

    def _describe(self, hdul: Any, index: int, hdu: Any, size: int) -> _Image:
        from astropy.io import fits

        compressed = isinstance(hdu, fits.CompImageHDU)
        hdr = hdu.header
        bitpix = _int(hdr.get("BITPIX"))
        naxis = _int(hdr.get("NAXIS"))
        dims = [_int(hdr.get(f"NAXIS{k}")) for k in range(1, (naxis or 0) + 1)]
        if bitpix not in _BITPIX or naxis is None or any(d is None or d < 0 for d in dims):
            raise ReadFailure("unreadable", "The FITS header's image description is not valid.")
        if naxis < 2:
            raise ReadFailure("unsupported-layout", "The FITS image is not two-dimensional.")
        if naxis > 3 and any(d != 1 for d in dims[3:]):
            raise ReadFailure("unsupported-layout", "FITS images with more than three axes are not analyzed.")
        w, h = dims[0], dims[1]
        planes = dims[2] if naxis >= 3 else 1
        if w == 0 or h == 0 or planes == 0:
            raise ReadFailure("empty", "The image has no pixels.")
        if w * h > MAX_PIXELS:
            raise ReadFailure("too-large", f"The image has more than {MAX_PIXELS // 1_000_000} million pixels.")
        if compressed and w * h * planes > MAX_COMPRESSED_CUBE_PIXELS:
            raise ReadFailure("too-large", "The compressed cube is too large to decompress.")
        if not compressed:
            need = hdul.fileinfo(index)["datLoc"] + w * h * planes * abs(bitpix) // 8
            if need > size:
                raise ReadFailure("truncated", "The file ends before the image data does.")
        return _Image(hdu_index=index, hdu=hdu, planes=planes, rgb=planes == 3)

    def _frame(self, im: _Image, plane: int, part: str | None, index: int | None) -> Frame:
        hdr = im.hdu.header
        raw = im.hdu.data
        if raw is None:
            raise ReadFailure("empty", "The image has no pixels.")
        raw = np.asarray(raw)
        h, w = raw.shape[-2:]
        if im.rgb:
            cube = raw.reshape(3, h, w)
        else:
            cube = raw.reshape(-1, h, w)[plane]
        data = _scaled(cube, hdr)
        header = _header_dict(hdr)
        extra: dict[str, Any] = {"format": self.format, "conversion": self.conversion}
        if im.rgb:
            return to_frame(data, header, part, index=index, color="rgb",
                            color_method="conversion" if self.conversion else "header-hint", **extra)
        hint = bayer_hint(header)
        if hint or self.cfa_from_conversion:
            return to_frame(data, header, part, index=index, color="cfa",
                            cfa_pattern=stored_pattern(hint, h, header) if hint else None,
                            color_method="conversion" if self.cfa_from_conversion else "header-hint", **extra)
        return to_frame(data, header, part, index=index, **extra)


@contextlib.contextmanager
def _quiet() -> Iterator[None]:
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        yield


def _part_label(im: _Image, plane: int, several_hdus: bool) -> str:
    if im.planes > 1 and not im.rgb:
        return f"HDU {im.hdu_index} plane {plane + 1}" if several_hdus else f"plane {plane + 1}"
    return f"HDU {im.hdu_index}"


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


def reader_for(name: str) -> Any:
    """The reader for a file name; ReadFailure("unsupported-format") when there is none."""
    from . import adv, convert, ser  # here: they import this module

    lower = name.lower()
    if lower.endswith(FITS_EXTENSIONS):
        return FitsReader()
    if lower.endswith(".xisf"):
        return convert.SirilReader("xisf")
    if lower.endswith(RAW_EXTENSIONS):
        return convert.SirilReader("raw", "." + lower.rsplit(".", 1)[-1])
    if lower.endswith(".ser"):
        return ser.SerReader()
    if lower.endswith(".adv"):
        return adv.AdvReader()
    if lower.endswith(".avi"):
        return convert.AviReader()
    if lower.endswith(TEXT_EXTENSIONS):
        raise ReadFailure("unsupported-format", "Text files are kept but not analyzed.")
    raise ReadFailure("unsupported-format", "This file type is not analyzed.")


def read_frames(path: Path, name: str | None = None, options: ReadOptions | None = None) -> Iterator[Frame]:
    """The images of PATH (its reader chosen by NAME, default the path's name). Videos give their sampled frames."""
    reader = reader_for(name or path.name)
    if hasattr(reader, "video"):
        yield from reader.video(path, options or ReadOptions()).samples()
    else:
        yield from reader.frames(path, options or ReadOptions())
