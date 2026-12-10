# SPDX-License-Identifier: Apache-2.0
"""Zip streaming (frame_analysis.zipstream, T-080): zipfile over S3 ranged reads through a fake client (no AWS),
entries one at a time, and the T-070 limits, whose constants must match shared/responses/zip.ts."""
from __future__ import annotations

import io
import re
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest import mock

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from frame_analysis import zipstream  # noqa: E402
from frame_analysis.readers import ReadFailure  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]


class FakeS3:
    """get_object/head_object over in-memory objects, recording every Range asked for."""

    def __init__(self, objects: dict[str, bytes]):
        self.objects = objects
        self.ranges: list[tuple[int, int]] = []

    def head_object(self, *, Bucket: str, Key: str) -> dict:
        return {"ContentLength": len(self.objects[Key])}

    def get_object(self, *, Bucket: str, Key: str, Range: str) -> dict:
        m = re.fullmatch(r"bytes=(\d+)-(\d+)", Range)
        assert m, Range
        a, b = int(m[1]), int(m[2])
        assert 0 <= a <= b < len(self.objects[Key]), Range
        self.ranges.append((a, b))
        return {"Body": io.BytesIO(self.objects[Key][a:b + 1])}


def make_zip(files: dict[str, bytes], method: int = zipfile.ZIP_DEFLATED) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=method) as z:
        for name, data in files.items():
            z.writestr(name, data)
    return buf.getvalue()


class ConstantsTest(unittest.TestCase):
    def test_limits_match_shared_zip_ts(self):
        ts = (ROOT / "shared" / "responses" / "zip.ts").read_text()

        def const(name: str) -> str:
            m = re.search(rf"export const {name} = ([^;]+);", ts)
            self.assertIsNotNone(m, name)
            return m[1].replace("_", "").strip()

        self.assertEqual(eval(const("ZIP_TAIL_BYTES")), zipstream.ZIP_TAIL_BYTES)  # nosec B307: our own constant
        self.assertEqual(int(const("ZIP_MAX_ENTRIES")), zipstream.ZIP_MAX_ENTRIES)
        self.assertEqual(int(const("ZIP_MAX_RATIO")), zipstream.ZIP_MAX_RATIO)
        exts = re.search(r"EXECUTABLE_EXTENSIONS = \[([^\]]+)\]", ts)[1]
        self.assertEqual(tuple(re.findall(r"'([^']+)'", exts)), zipstream.EXECUTABLE_EXTENSIONS)


class RangeReaderTest(unittest.TestCase):
    def test_reads_seeks_and_fetches_only_what_is_asked(self):
        data = np.random.default_rng(1).integers(0, 256, 1_000_003, dtype=np.uint8).tobytes()
        s3 = FakeS3({"k": data})
        r = zipstream.S3RangeReader(s3, "b", "k", chunk=65536)
        self.assertEqual(r.size, len(data))
        r.seek(500_000)
        self.assertEqual(r.read(10), data[500_000:500_010])
        self.assertEqual(r.tell(), 500_010)
        r.seek(-5, io.SEEK_END)
        self.assertEqual(r.read(100), data[-5:])
        self.assertEqual(r.read(10), b"")
        r.seek(65530)
        self.assertEqual(r.read(20), data[65530:65550])  # across a chunk boundary
        self.assertLess(sum(b - a + 1 for a, b in s3.ranges), 5 * 65536)
        with self.assertRaises(ValueError):
            r.seek(-1)

    def test_size_given_skips_head(self):
        s3 = FakeS3({"k": b"abc"})
        s3.head_object = mock.Mock(side_effect=AssertionError("no HEAD"))
        self.assertEqual(zipstream.S3RangeReader(s3, "b", "k", size=3).read(), b"abc")


class ZipTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)

    def tearDown(self):
        self.tmp.cleanup()

    def open(self, blob: bytes, chunk: int = zipstream.RANGE_CHUNK) -> tuple[zipfile.ZipFile, FakeS3]:
        s3 = FakeS3({"responses/r/archive.zip": blob})
        reader = zipstream.S3RangeReader(s3, "bucket", "responses/r/archive.zip", chunk=chunk)
        return zipstream.open_zip(reader, reader.size), s3

    def test_entries_stream_one_at_a_time_with_sha256(self):
        rng = np.random.default_rng(2)
        files = {f"lights/{i}.fits": rng.integers(0, 256, 300_000, dtype=np.uint8).tobytes() for i in range(5)}
        files["darks/"] = b""
        blob = make_zip(files, method=zipfile.ZIP_STORED)
        zf, s3 = self.open(blob, chunk=65536)
        es = zipstream.entries(zf)
        self.assertEqual([e.path for e in es], [f"lights/{i}.fits" for i in range(5)])  # directories left out
        self.assertEqual((es[0].name, es[0].folder), ("0.fits", "lights"))
        before = len(s3.ranges)
        import hashlib
        digest = zipstream.extract(zf, es[3], self.dir / "e3")
        self.assertEqual((self.dir / "e3").read_bytes(), files["lights/3.fits"])
        self.assertEqual(digest, hashlib.sha256(files["lights/3.fits"]).hexdigest())
        # Only about that entry's bytes were fetched, not the archive.
        fetched = sum(b - a + 1 for a, b in s3.ranges[before:])
        self.assertLess(fetched, 300_000 + 3 * 65536)
        self.assertLess(fetched, len(blob) / 2)

    def test_entry_limits(self):
        zeros = b"\0" * 2_000_000  # deflates far beyond 100×
        files = {
            "ok/a.fits": np.random.default_rng(3).integers(0, 256, 60_000, dtype=np.uint8).tobytes(),  # keeps the archive under 100×
            "../evil.fits": b"x" * 10, "/abs.fits": b"x" * 10, "C:/win.fits": b"x" * 10,
            "tools/run.EXE": b"MZ" * 10, "Some.app/Contents/x": b"x" * 10, "run.sh. ": b"x" * 10,
            "bomb.fits": zeros,
        }
        zf, _ = self.open(make_zip(files))
        got = {e.path: (e.skip[0] if e.skip else None) for e in zipstream.entries(zf)}
        self.assertEqual(got, {
            "ok/a.fits": None, "../evil.fits": "unsafe-path", "/abs.fits": "unsafe-path", "C:/win.fits": "unsafe-path",
            "tools/run.EXE": "executable", "Some.app/Contents/x": "executable", "run.sh. ": "executable",
            "bomb.fits": "zip-limit",
        })
        bomb = next(e for e in zipstream.entries(zf) if e.path == "bomb.fits")
        with self.assertRaises(ReadFailure) as ctx:
            zipstream.extract(zf, bomb, self.dir / "x")
        self.assertEqual(ctx.exception.code, "zip-limit")
        self.assertFalse((self.dir / "x").exists())

    def test_encrypted_and_unsupported_method(self):
        blob = bytearray(make_zip({"a.fits": b"abc" * 100, "b.fits": b"def" * 100}, method=zipfile.ZIP_STORED))
        # Set the encryption bit of a.fits and an unknown method (99) on b.fits in the central directory.
        cd = blob.find(b"PK\x01\x02")
        blob[cd + 8] |= 1
        cd2 = blob.find(b"PK\x01\x02", cd + 4)
        blob[cd2 + 10:cd2 + 12] = (99).to_bytes(2, "little")
        zf, _ = self.open(bytes(blob))
        got = {e.path: e.skip[0] for e in zipstream.entries(zf)}
        self.assertEqual(got, {"a.fits": "encrypted", "b.fits": "unsupported-format"})

    def test_archive_limits(self):
        many = make_zip({f"{i}.txt": b"" for i in range(30)})
        with mock.patch.object(zipstream, "ZIP_MAX_ENTRIES", 20), self.assertRaises(ReadFailure) as ctx:
            self.open(many)
        self.assertEqual(ctx.exception.code, "zip-limit")
        with mock.patch.object(zipstream, "ZIP_TAIL_BYTES", 100), self.assertRaises(ReadFailure) as ctx:
            self.open(many)
        self.assertEqual(ctx.exception.code, "zip-limit")
        # The whole archive expands more than 100× (each entry alone would too).
        with self.assertRaises(ReadFailure) as ctx:
            self.open(make_zip({"a.fits": b"\0" * 5_000_000}))
        self.assertEqual(ctx.exception.code, "zip-limit")

    def test_an_entry_larger_than_it_declares_is_stopped(self):
        blob = bytearray(make_zip({"a.fits": b"A" * 1000}, method=zipfile.ZIP_STORED))
        zf, _ = self.open(bytes(blob))
        (entry,) = zipstream.entries(zf)
        entry.info.file_size = 100  # a lying directory
        with self.assertRaises(ReadFailure) as ctx:
            zipstream.extract(zf, entry, self.dir / "a")
        self.assertIn(ctx.exception.code, ("zip-limit", "unreadable"))
        self.assertFalse((self.dir / "a").exists())

    def test_damaged_archives_fail_with_a_reason(self):
        good = make_zip({"a.fits": b"x" * 5000})
        cases = [b"", b"not a zip at all" * 10, good[:-10], good[:100] + b"\0" * 50 + good[150:]]
        for blob in cases:
            with self.subTest(len=len(blob)):
                try:
                    zf, _ = self.open(blob)
                except ReadFailure as failure:
                    self.assertIn(failure.code, ("unreadable", "zip-limit"))
                    continue
                for e in zipstream.entries(zf):
                    with self.assertRaises(ReadFailure):
                        zipstream.extract(zf, e, self.dir / "x")

    def test_zip64_archive(self):
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w", allowZip64=True) as z:
            for i in range(3):
                with z.open(f"{i}.fits", "w", force_zip64=True) as f:
                    f.write(b"y" * 1000)
        zf, _ = self.open(buf.getvalue())
        self.assertEqual(len(zipstream.entries(zf)), 3)


if __name__ == "__main__":
    unittest.main()
