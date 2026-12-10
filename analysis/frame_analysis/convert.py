# SPDX-License-Identifier: Apache-2.0
"""Conversions through separate programs (docs/design/frame-analysis.md §3, §5; CLAUDE.md rule 1's exception):
`siril-cli` (GPL-3+) turns XISF and DSLR raw into a temporary FITS, and `ffmpeg` (GPL-2+) decodes AVI to raw frames
on a pipe, with `ffprobe` describing the stream. They are only ever run as subprocesses with a fixed argv (no
shell), never imported or linked.

- **siril-cli**: the original is linked (never copied or changed) into a fresh directory under the scratch
  directory as `input.<ext>`, so neither its name nor its path reaches the script; the script is
  `requires 1.2.0` / `setext fits` / `load input.<ext>` / `save output`, run with `-d DIR -s SCRIPT`. The FITS is
  read by readers.FitsReader and the directory removed when the file's frames have been read (or on any failure).
  Siril opens the first image of a multi-image XISF file. DSLR raw comes out as a CFA mosaic with BAYERPAT.
- **ffmpeg**: `ffprobe -f avi` gives width, height, pixel format, frame count and nominal rate; then
  `ffmpeg -nostdin -v error -f avi -i FILE -map 0:v:0 -f rawvideo -pix_fmt FMT pipe:` streams the frames (the AVI
  demuxer is forced, so no other demuxer or protocol is ever chosen from the file's contents). Grey and YUV video
  is read as luminance (`gray`, or `gray16le` for more than 8 bits); RGB video as `rgb24`/`rgb48le`, measured on
  its green plane. AVI carries no reliable timestamps: timing is "none" and the rate is the header's.

Failures map to row reasons: a missing program → `converter-missing`; over the time limit → `timeout`; a non-zero
exit, no output or unreadable output → `conversion-failed`. The programs' own messages never reach a row.
"""
from __future__ import annotations

import json
import math
import subprocess  # nosec B404: fixed argv, no shell (module docstring)
import tempfile
import threading
from collections.abc import Iterator
from dataclasses import dataclass
from fractions import Fraction
from pathlib import Path
from typing import Any

import numpy as np

from .readers import (MAX_FILE_BYTES, MAX_PIXELS, RAW_EXTENSIONS, FitsReader, Frame, ReadFailure, ReadOptions,
                      VideoInfo, sample_step, to_frame)

SIRIL_TIMEOUT_S = 300.0
PROBE_TIMEOUT_S = 60.0
VIDEO_TIMEOUT_S = 3600.0
MAX_VIDEO_FRAMES = 10_000_000  # a decode that runs past this many frames is stopped (≈ 4 days at 25 fps)

SIRIL_SCRIPT = "requires 1.2.0\nsetext fits\nload {name}\nsave output\n"


@dataclass(frozen=True)
class Converters:
    siril: str = "siril-cli"
    ffmpeg: str = "ffmpeg"
    ffprobe: str = "ffprobe"
    siril_timeout_s: float = SIRIL_TIMEOUT_S
    probe_timeout_s: float = PROBE_TIMEOUT_S
    video_timeout_s: float = VIDEO_TIMEOUT_S


def _converters(options: ReadOptions) -> Converters:
    return options.converters if isinstance(options.converters, Converters) else Converters()


def _run(argv: list[str], *, cwd: Path | None, timeout: float, what: str) -> subprocess.CompletedProcess[bytes]:
    try:
        return subprocess.run(argv, cwd=cwd, capture_output=True, timeout=timeout, check=False,  # nosec B603: fixed argv
                              stdin=subprocess.DEVNULL)
    except subprocess.TimeoutExpired:
        raise ReadFailure("timeout", f"The {what} took longer than {timeout:g} s.") from None
    except (FileNotFoundError, PermissionError):
        raise ReadFailure("converter-missing", f"The program for the {what} is not installed.") from None
    except OSError:
        raise ReadFailure("conversion-failed", f"The program for the {what} could not be started.") from None


# --------------------------------------------------------------------------------------------- siril-cli


class SirilReader:
    """XISF (format "xisf") or DSLR raw (format "raw") through siril-cli → temporary FITS → FitsReader."""

    def __init__(self, format: str, extension: str | None = None):
        if format not in ("xisf", "raw"):
            raise ValueError(format)
        self.format = format
        # The extension siril-cli needs to pick its reader, from the file's logical name (a zip entry is extracted
        # under a neutral name); only known extensions are ever written into the script.
        ext = (extension or "").lower()
        self.extension = ".xisf" if format == "xisf" else (ext if ext in RAW_EXTENSIONS else ".dng")

    def frames(self, path: Path, options: ReadOptions | None = None) -> Iterator[Frame]:
        options = options or ReadOptions()
        conv = _converters(options)
        if path.stat().st_size > MAX_FILE_BYTES:
            raise ReadFailure("too-large", "The file is larger than 40 GB.")
        ext = self.extension
        with tempfile.TemporaryDirectory(prefix="siril-", dir=options.scratch) as tmp:
            work = Path(tmp)
            source = work / f"input{ext}"
            source.symlink_to(path.resolve())
            script = work / "convert.ssf"
            script.write_text(SIRIL_SCRIPT.format(name=source.name))
            proc = _run([conv.siril, "-d", str(work), "-s", str(script)], cwd=work, timeout=conv.siril_timeout_s,
                        what="conversion")
            out = work / "output.fits"
            if proc.returncode != 0 or not out.is_file():
                raise ReadFailure("conversion-failed", "The file could not be converted to FITS.")
            source.unlink()
            reader = FitsReader(format=self.format, conversion="siril-cli", cfa_from_conversion=self.format == "raw")
            try:
                yield from reader.frames(out, options)
            except ReadFailure as failure:
                if failure.code in ("not-fits", "truncated", "unreadable"):
                    raise ReadFailure("conversion-failed", "The converted file could not be read.") from None
                raise


# --------------------------------------------------------------------------------------------- ffmpeg

# ffmpeg pixel formats → (output pix_fmt, numpy dtype, channels).
GRAY8 = ("gray", np.uint8, 1)
GRAY16 = ("gray16le", np.dtype("<u2"), 1)
RGB24 = ("rgb24", np.uint8, 3)
RGB48 = ("rgb48le", np.dtype("<u2"), 3)


def output_format(pix_fmt: str) -> tuple[str, Any, int]:
    """The raw format to ask ffmpeg for: luminance for grey, palette and YUV video, RGB for RGB video; 16 bits when
    the source has more than 8."""
    p = pix_fmt.lower()
    deep = any(t in p for t in ("10", "12", "14", "16", "48", "64"))
    if p.startswith("gray") or p.startswith(("yuv", "yuyv", "uyvy", "yvyu", "nv", "pal8", "y8", "y16", "ya")):
        return GRAY16 if deep else GRAY8
    if "rgb" in p or "bgr" in p or "gbr" in p or p.startswith(("argb", "abgr", "0rgb", "0bgr")):
        return RGB48 if deep else RGB24
    return GRAY16 if deep else GRAY8


@dataclass
class Probe:
    width: int
    height: int
    pix_fmt: str
    frames: int | None
    rate: float | None


def parse_probe(text: bytes) -> Probe:
    try:
        doc = json.loads(text.decode("utf-8", errors="replace"))
        stream = doc["streams"][0]
        width, height = int(stream["width"]), int(stream["height"])
        pix_fmt = str(stream.get("pix_fmt") or "")
    except (ValueError, KeyError, IndexError, TypeError):
        raise ReadFailure("conversion-failed", "The video stream could not be described.") from None
    if width <= 0 or height <= 0 or not pix_fmt:
        raise ReadFailure("conversion-failed", "The video stream has no usable frame size or pixel format.")
    if width * height > MAX_PIXELS:
        raise ReadFailure("too-large", f"The video frames have more than {MAX_PIXELS // 1_000_000} million pixels.")
    frames = _positive_int(stream.get("nb_frames"))
    rate = _rate(stream.get("avg_frame_rate")) or _rate(stream.get("r_frame_rate"))
    return Probe(width, height, pix_fmt[:32], frames, rate)


def _positive_int(v: Any) -> int | None:
    try:
        n = int(v)
    except (TypeError, ValueError):
        return None
    return n if n > 0 else None


def _rate(v: Any) -> float | None:
    try:
        r = float(Fraction(str(v)))
    except (ValueError, ZeroDivisionError):
        return None
    return r if math.isfinite(r) and 0 < r < 100_000 else None


class AviReader:
    """AVI through ffprobe and ffmpeg (a Video: sampled frames, no timestamps)."""

    def video(self, path: Path, options: ReadOptions | None = None) -> _AviVideo:
        return _AviVideo(path, options or ReadOptions())


class _AviVideo:
    def __init__(self, path: Path, options: ReadOptions):
        self.path, self.options = path, options
        self.conv = _converters(options)
        if path.stat().st_size > MAX_FILE_BYTES:
            raise ReadFailure("too-large", "The file is larger than 40 GB.")
        proc = _run([self.conv.ffprobe, "-v", "error", "-f", "avi", "-select_streams", "v:0", "-show_entries",
                     "stream=width,height,pix_fmt,nb_frames,avg_frame_rate,r_frame_rate", "-of", "json",
                     f"file:{path.resolve()}"], cwd=None, timeout=self.conv.probe_timeout_s, what="video probe")
        if proc.returncode != 0:
            raise ReadFailure("conversion-failed", "The video could not be read.")
        self.probe = parse_probe(proc.stdout)
        self.sample_every = sample_step(self.probe.frames, options)
        self._count: int | None = None

    def samples(self) -> Iterator[Frame]:
        fmt, dtype, channels = output_format(self.probe.pix_fmt)
        w, h = self.probe.width, self.probe.height
        frame_bytes = w * h * channels * np.dtype(dtype).itemsize
        argv = [self.conv.ffmpeg, "-nostdin", "-v", "error", "-f", "avi", "-i", f"file:{self.path.resolve()}",
                "-map", "0:v:0", "-f", "rawvideo", "-pix_fmt", fmt, "pipe:"]
        try:
            proc = subprocess.Popen(argv, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,  # nosec B603: fixed argv
                                    stderr=subprocess.DEVNULL)
        except (FileNotFoundError, PermissionError):
            raise ReadFailure("converter-missing", "The program for the video decoding is not installed.") from None
        except OSError:
            raise ReadFailure("conversion-failed", "The video decoder could not be started.") from None
        timed_out = threading.Event()

        def kill() -> None:
            timed_out.set()
            proc.kill()

        timer = threading.Timer(self.conv.video_timeout_s, kill)
        timer.daemon = True
        timer.start()
        count = sampled = 0
        try:
            assert proc.stdout is not None  # noqa: S101 — set by stdout=PIPE
            while count < MAX_VIDEO_FRAMES:
                buf = _read_exactly(proc.stdout, frame_bytes)
                if buf is None:
                    break
                if count % self.sample_every == 0 and sampled < self.options.max_samples:
                    data = np.frombuffer(buf, dtype=dtype)
                    if channels == 1:
                        image = data.reshape(h, w).astype(np.dtype(dtype).newbyteorder("="))
                        frame = to_frame(image, {}, None, format="avi", conversion="ffmpeg")
                    else:
                        image = data.reshape(h, w, 3).transpose(2, 0, 1).astype(np.dtype(dtype).newbyteorder("="))
                        frame = to_frame(image, {}, None, color="rgb", color_method="format", format="avi",
                                         conversion="ffmpeg")
                    sampled += 1
                    count += 1
                    yield frame
                else:
                    count += 1
        finally:
            if proc.poll() is None:
                proc.kill()
            if proc.stdout is not None:
                proc.stdout.close()
            proc.wait()
            timer.cancel()
        if timed_out.is_set():
            raise ReadFailure("timeout", f"Decoding the video took longer than {self.conv.video_timeout_s:g} s.")
        if count == 0:
            raise ReadFailure("conversion-failed", "No video frames could be decoded.")
        self._count = count

    def info(self) -> VideoInfo:
        if self._count is None:
            raise RuntimeError("samples() must be read first")
        return VideoInfo(frames=self._count, frames_from_header=self.probe.frames, timestamps="none",
                         time_source="none", frame_rate_from_header=self.probe.rate)


def _read_exactly(stream: Any, n: int) -> bytes | None:
    """N bytes from STREAM, or None at the end (a partial last frame is dropped)."""
    chunks, got = [], 0
    while got < n:
        b = stream.read(n - got)
        if not b:
            return None
        chunks.append(b)
        got += len(b)
    return b"".join(chunks)

