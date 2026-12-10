# SPDX-License-Identifier: Apache-2.0
"""Zip-mode responses (docs/design/frame-analysis.md §3): the zip stays in S3 and Python's zipfile reads it
through ranged GETs, one entry at a time, onto the task's disk. The limits are T-070's
(shared/responses/zip.ts; analysis/test/test_zipstream.py checks the copies below still match it) plus the
design's per-entry 40 GB:

- the central directory must fit in the last ZIP_TAIL_BYTES (checked before zipfile parses it);
- at most ZIP_MAX_ENTRIES entries, and the archive's uncompressed ÷ compressed ratio at most ZIP_MAX_RATIO;
- per entry: no absolute or `..` paths, no executables, no encryption, ratio at most ZIP_MAX_RATIO,
  uncompressed at most ENTRY_MAX_BYTES; extraction stops if an entry yields more bytes than it declared.

The S3 client is injected (anything with boto3's `get_object(Bucket=, Key=, Range=)` and
`head_object(Bucket=, Key=)`), so tests never touch AWS.
"""
from __future__ import annotations

import hashlib
import io
import posixpath
import re
import struct
import zipfile
from dataclasses import dataclass
from pathlib import Path
from typing import Any, BinaryIO

from .readers import ReadFailure

ZIP_TAIL_BYTES = 8 * 1024 * 1024
ZIP_MAX_ENTRIES = 100_000
ZIP_MAX_RATIO = 100
EXECUTABLE_EXTENSIONS = (
    ".exe", ".bat", ".cmd", ".com", ".ps1", ".sh", ".js", ".vbs", ".lnk", ".scr", ".msi", ".jar", ".app", ".dll",
)
ENTRY_MAX_BYTES = 40 * 10**9
RANGE_CHUNK = 8 * 1024 * 1024  # bytes per ranged GET
COPY_CHUNK = 1024 * 1024
SUPPORTED_METHODS = {zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED, zipfile.ZIP_BZIP2, zipfile.ZIP_LZMA}


class S3RangeReader(io.RawIOBase):
    """A seekable, read-only file over one S3 object, fetched in RANGE_CHUNK ranged GETs (one chunk cached)."""

    def __init__(self, client: Any, bucket: str, key: str, size: int | None = None, chunk: int = RANGE_CHUNK):
        super().__init__()
        self._client, self._bucket, self._key, self._chunk = client, bucket, key, chunk
        self._size = int(size if size is not None else client.head_object(Bucket=bucket, Key=key)["ContentLength"])
        self._pos = 0
        self._cache_start = -1
        self._cache = b""
        self.requests = 0  # ranged GETs made (for tests and logs)

    def readable(self) -> bool:
        return True

    def seekable(self) -> bool:
        return True

    @property
    def size(self) -> int:
        return self._size

    def tell(self) -> int:
        return self._pos

    def seek(self, offset: int, whence: int = io.SEEK_SET) -> int:
        base = {io.SEEK_SET: 0, io.SEEK_CUR: self._pos, io.SEEK_END: self._size}[whence]
        pos = base + offset
        if pos < 0:
            raise ValueError("negative seek position")
        self._pos = pos
        return pos

    def _fetch(self, start: int) -> None:
        end = min(self._size, start + self._chunk) - 1
        self.requests += 1
        body = self._client.get_object(Bucket=self._bucket, Key=self._key, Range=f"bytes={start}-{end}")["Body"]
        data = body.read()
        if len(data) != end - start + 1:
            raise OSError("short ranged read")
        self._cache_start, self._cache = start, data

    def readinto(self, buffer: Any) -> int:
        view = memoryview(buffer).cast("B")
        want = min(len(view), max(0, self._size - self._pos))
        done = 0
        while done < want:
            p = self._pos + done
            if not (self._cache_start <= p < self._cache_start + len(self._cache)):
                self._fetch(p - p % self._chunk)
            off = p - self._cache_start
            n = min(want - done, len(self._cache) - off)
            view[done:done + n] = self._cache[off:off + n]
            done += n
        self._pos += done
        return done


def _central_directory(fp: BinaryIO, size: int) -> tuple[int, int, int]:
    """(entries, directory size, directory offset) from the end records, before zipfile reads anything."""
    tail_len = min(size, 22 + 0xFFFF + 20)
    fp.seek(size - tail_len)
    tail = fp.read(tail_len)
    i = tail.rfind(b"PK\x05\x06")
    if i < 0 or i + 22 > len(tail):
        raise ReadFailure("unreadable", "No zip directory was found at the end of the archive.")
    _, disk, cd_disk, _, total, cd_size, cd_offset, _ = struct.unpack("<IHHHHIIH", tail[i:i + 22])
    if disk or cd_disk:
        raise ReadFailure("unreadable", "Split (multi-part) zips are not accepted.")
    if total == 0xFFFF or cd_size == 0xFFFFFFFF or cd_offset == 0xFFFFFFFF:
        loc = i - 20
        if loc >= 0 and tail[loc:loc + 4] == b"PK\x06\x07":
            rec = struct.unpack("<Q", tail[loc + 8:loc + 16])[0]
            fp.seek(rec)
            z = fp.read(56)
            if len(z) == 56 and z[:4] == b"PK\x06\x06":
                total, cd_size, cd_offset = struct.unpack("<QQQ", z[32:56])
    return total, cd_size, cd_offset


def open_zip(fp: BinaryIO, size: int) -> zipfile.ZipFile:
    """zipfile over FP after the archive-level limits; ReadFailure("zip-limit") when one is exceeded."""
    total, cd_size, _ = _central_directory(fp, size)
    if cd_size > ZIP_TAIL_BYTES:
        raise ReadFailure("zip-limit", "The zip directory is larger than 8 MB.")
    if total > ZIP_MAX_ENTRIES:
        raise ReadFailure("zip-limit", f"The zip holds more than {ZIP_MAX_ENTRIES:,} entries.")
    fp.seek(0)
    try:
        zf = zipfile.ZipFile(fp)
    except (zipfile.BadZipFile, OSError, ValueError, EOFError, struct.error):
        raise ReadFailure("unreadable", "The zip archive could not be read.") from None
    infos = zf.infolist()
    compressed = sum(i.compress_size for i in infos)
    uncompressed = sum(i.file_size for i in infos)
    if _ratio(compressed, uncompressed) > ZIP_MAX_RATIO:
        zf.close()
        raise ReadFailure("zip-limit", f"The zip expands more than {ZIP_MAX_RATIO}×.")
    return zf


def _ratio(compressed: int, uncompressed: int) -> float:
    if uncompressed == 0:
        return 0.0
    return float("inf") if compressed == 0 else uncompressed / compressed


def _unsafe(name: str) -> bool:
    return (name.startswith(("/", "\\")) or bool(re.match(r"^[A-Za-z]:", name)) or "\0" in name
            or any(s.strip() == ".." for s in re.split(r"[\\/]", name)))


def _executable(name: str) -> bool:
    segments = [s for s in re.split(r"[\\/]", name) if s]
    last = re.sub(r"[. ]+$", "", segments[-1] if segments else "").lower()
    return last.endswith(EXECUTABLE_EXTENSIONS) or any(
        re.sub(r"[. ]+$", "", s).lower().endswith(".app") for s in segments)


@dataclass
class Entry:
    info: zipfile.ZipInfo
    index: int
    path: str  # as stored (shown, never used as a file system path)
    skip: tuple[str, str] | None  # (reason code, message) when the entry is not extracted

    @property
    def name(self) -> str:
        return posixpath.basename(self.path.replace("\\", "/"))

    @property
    def folder(self) -> str | None:
        folder = posixpath.dirname(self.path.replace("\\", "/"))
        return folder or None


def entries(zf: zipfile.ZipFile) -> list[Entry]:
    """Every file entry (directories left out), each with the reason it is skipped, if it is."""
    out = []
    for index, info in enumerate(zf.infolist()):
        name = info.filename
        if info.is_dir() or name.endswith("\\"):
            continue
        skip = None
        if _unsafe(name):
            skip = ("unsafe-path", "The entry's path leaves the archive.")
        elif _executable(name):
            skip = ("executable", "Executable files are not accepted.")
        elif info.flag_bits & 0x1:
            skip = ("encrypted", "The entry is encrypted.")
        elif info.compress_type not in SUPPORTED_METHODS:
            skip = ("unsupported-format", "The entry's compression method is not supported.")
        elif info.file_size > ENTRY_MAX_BYTES:
            skip = ("too-large", "The entry is larger than 40 GB.")
        elif _ratio(info.compress_size, info.file_size) > ZIP_MAX_RATIO:
            skip = ("zip-limit", f"The entry expands more than {ZIP_MAX_RATIO}×.")
        out.append(Entry(info=info, index=index, path=name, skip=skip))
    return out


def extract(zf: zipfile.ZipFile, entry: Entry, dest: Path) -> str:
    """Streams ENTRY to DEST (never more than it declared); returns its SHA-256."""
    if entry.skip:
        raise ReadFailure(*entry.skip)
    digest = hashlib.sha256()
    written = 0
    limit = entry.info.file_size
    try:
        with zf.open(entry.info) as src, open(dest, "wb") as out:
            while chunk := src.read(COPY_CHUNK):
                written += len(chunk)
                if written > limit:
                    raise ReadFailure("zip-limit", "The entry holds more data than it declares.")
                digest.update(chunk)
                out.write(chunk)
    except ReadFailure:
        dest.unlink(missing_ok=True)
        raise
    except (zipfile.BadZipFile, OSError, EOFError, ValueError, NotImplementedError, RuntimeError):
        dest.unlink(missing_ok=True)
        raise ReadFailure("unreadable", "The entry could not be decompressed.") from None
    return digest.hexdigest()


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as f:
        while chunk := f.read(COPY_CHUNK):
            digest.update(chunk)
    return digest.hexdigest()
