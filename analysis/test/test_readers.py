# SPDX-License-Identifier: Apache-2.0
"""Readers (frame_analysis.readers, T-080): FITS and .fz sample types and scaling, and malformed or hostile files,
which must fail with a reason (through analyze_file: a row), never crash."""
from __future__ import annotations

import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np
from astropy.io import fits

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from frame_analysis import analyze, readers  # noqa: E402
from synth import frames  # noqa: E402

CTX = analyze.Context(solver=None)


class ReaderTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)
        self.rng = np.random.default_rng(80)

    def tearDown(self):
        self.tmp.cleanup()

    def frame(self, path: Path, name: str | None = None) -> readers.Frame:
        (f,) = list(readers.read_frames(path, name))
        return f

    def fail_code(self, path: Path, name: str | None = None) -> str:
        with self.assertRaises(readers.ReadFailure) as ctx:
            list(readers.read_frames(path, name))
        return ctx.exception.code

    def row(self, path: Path, name: str | None = None) -> dict:
        (r,) = analyze.analyze_file(path, file_id="f", name=name or path.name, context=CTX, category="bias")
        return r

    def test_sample_types_and_scaling_are_read_exactly(self):
        cases = {
            "uint16": self.rng.integers(0, 65536, (37, 53), dtype=np.uint16),
            "int16": self.rng.integers(-32768, 32767, (37, 53), dtype=np.int16),
            "uint8": self.rng.integers(0, 256, (37, 53), dtype=np.uint8),
            "int32": self.rng.integers(-2**31, 2**31 - 1, (37, 53), dtype=np.int32),
            "uint32": self.rng.integers(0, 2**32 - 1, (37, 53), dtype=np.uint32),
            "float32": self.rng.random((37, 53), dtype=np.float32),
            "float64": self.rng.random((37, 53)) * 1000,
        }
        for name, data in cases.items():
            with self.subTest(name):
                p = frames.write_fits(self.dir / f"{name}.fits", data)
                f = self.frame(p)
                self.assertEqual(f.sample_type, name)
                np.testing.assert_array_equal(f.pixels, data.astype(np.float32))
                self.assertEqual((f.height, f.width), (37, 53))

    def test_saturation_follows_the_sample_type(self):
        for data, want in ((np.zeros((4, 4), np.uint16), 65535.0), (np.zeros((4, 4), np.uint8), 255.0),
                           (np.full((4, 4), 0.5, np.float32), 1.0), (np.full((4, 4), 300.0, np.float32), 300.0)):
            with self.subTest(dtype=data.dtype, want=want):
                self.assertEqual(self.frame(frames.write_fits(self.dir / "s.fits", data)).saturation, want)

    def test_bscale_and_blank_give_floats_with_nan(self):
        raw = np.array([[1, 2], [3, -32768]], dtype=np.int16)
        hdu = fits.PrimaryHDU(raw)
        hdu.header["BSCALE"], hdu.header["BZERO"], hdu.header["BLANK"] = 2.0, 10.0, -32768
        hdu.writeto(self.dir / "b.fits", output_verify="ignore")
        f = self.frame(self.dir / "b.fits")
        np.testing.assert_array_equal(f.pixels[0], [12.0, 14.0])
        self.assertTrue(np.isnan(f.pixels[1, 1]))

    def test_tile_compressed_fits(self):
        data = self.rng.integers(0, 65536, (64, 80), dtype=np.uint16)
        for name in ("a.fits.fz", "a.fz", "a.fit.fz"):
            with self.subTest(name):
                p = frames.write_fits(self.dir / name, data, {"EXPTIME": 5.0}, compressed=True)
                f = self.frame(p)
                np.testing.assert_array_equal(f.pixels, data.astype(np.float32))
                self.assertEqual(f.header.get("EXPTIME"), 5.0)

    def test_not_fits_and_truncated(self):
        good = frames.write_fits(self.dir / "good.fits", self.rng.integers(0, 65536, (100, 100), dtype=np.uint16))
        raw = good.read_bytes()
        (self.dir / "text.fits").write_bytes(b"hello, this is not FITS" * 200)
        self.assertEqual(self.fail_code(self.dir / "text.fits"), "not-fits")
        (self.dir / "short.fits").write_bytes(raw[:1000])
        self.assertEqual(self.fail_code(self.dir / "short.fits"), "truncated")
        (self.dir / "cut.fits").write_bytes(raw[:2880 + 5000])
        self.assertEqual(self.fail_code(self.dir / "cut.fits"), "truncated")
        (self.dir / "empty.fits").write_bytes(b"")
        self.assertEqual(self.fail_code(self.dir / "empty.fits"), "not-fits")

    def header_only(self, cards: dict) -> Path:
        h = fits.Header()
        for k, v in cards.items():
            h[k] = v
        text = (b"SIMPLE  =                    T" + b" " * 50 + b"".join(
            c.image.encode() for c in h.cards if c.keyword != "SIMPLE") + b"END".ljust(80))
        text = text.ljust(-(-len(text) // 2880) * 2880, b" ")
        p = self.dir / "h.fits"
        p.write_bytes(text + b"\0" * 2880)
        return p

    def test_hostile_headers_fail_with_a_reason_without_allocating(self):
        cases = [
            ({"BITPIX": 7, "NAXIS": 2, "NAXIS1": 10, "NAXIS2": 10}, {"unreadable"}),
            ({"BITPIX": 16, "NAXIS": 2, "NAXIS1": -5, "NAXIS2": 10}, {"unreadable"}),
            ({"BITPIX": 16, "NAXIS": 2, "NAXIS1": 200000, "NAXIS2": 200000}, {"too-large"}),
            ({"BITPIX": 16, "NAXIS": 2, "NAXIS1": 10, "NAXIS2": 10000}, {"truncated"}),
            # Cubes are read since T-098 (planes, or RGB for three): hostile ones still fail before allocating.
            ({"BITPIX": 16, "NAXIS": 3, "NAXIS1": 100, "NAXIS2": 100, "NAXIS3": 10**6}, {"truncated"}),
            ({"BITPIX": 16, "NAXIS": 4, "NAXIS1": 4, "NAXIS2": 4, "NAXIS3": 3, "NAXIS4": 2}, {"unsupported-layout"}),
            ({"BITPIX": 16, "NAXIS": 3, "NAXIS1": 4, "NAXIS2": 4, "NAXIS3": 0}, {"empty"}),
            ({"BITPIX": 16, "NAXIS": 1, "NAXIS1": 16}, {"unsupported-layout"}),
            ({"BITPIX": 16, "NAXIS": 0}, {"unsupported-layout"}),
            ({"BITPIX": 16, "NAXIS": 2, "NAXIS1": 0, "NAXIS2": 4}, {"empty", "unsupported-layout"}),
            ({"BITPIX": 16, "NAXIS": 2, "NAXIS1": "ten", "NAXIS2": 4}, {"unreadable", "unsupported-layout"}),
            ({"BITPIX": 16, "NAXIS": 2, "NAXIS1": 4, "NAXIS2": 4, "BSCALE": 0}, {"unreadable"}),
        ]
        for cards, want in cases:
            with self.subTest(cards=cards):
                p = self.header_only(cards)
                self.assertIn(self.fail_code(p), want)
                r = self.row(p)
                self.assertIn(r["status"], ("failed", "skipped"))
                self.assertIn(r["reason"]["code"], want)

    def test_a_cube_of_one_plane_is_an_image(self):
        data = self.rng.integers(0, 1000, (1, 20, 30), dtype=np.int16)
        p = self.dir / "c.fits"
        fits.PrimaryHDU(data).writeto(p)
        np.testing.assert_array_equal(self.frame(p).pixels, data[0].astype(np.float32))

    def test_no_image_fails_and_a_lone_extension_is_read(self):
        a = self.rng.integers(0, 1000, (8, 8), dtype=np.int16)
        t = self.dir / "table.fits"
        fits.HDUList([fits.PrimaryHDU(), fits.BinTableHDU.from_columns([fits.Column("x", "E", array=[1.0])])]).writeto(t)
        self.assertEqual(self.fail_code(t), "unsupported-layout")
        # A primary without data and one image extension (as some programs write) is read.
        q = self.dir / "ext.fits"
        fits.HDUList([fits.PrimaryHDU(), fits.ImageHDU(a)]).writeto(q)
        np.testing.assert_array_equal(self.frame(q).pixels, a.astype(np.float32))

    def test_all_nan_and_too_many_pixels(self):
        p = frames.write_fits(self.dir / "nan.fits", np.full((8, 8), np.nan, np.float32))
        self.assertEqual(self.fail_code(p), "empty")
        old = readers.MAX_PIXELS
        readers.MAX_PIXELS = 50
        try:
            p = frames.write_fits(self.dir / "big.fits", np.zeros((8, 8), np.uint16))
            self.assertEqual(self.fail_code(p), "too-large")
        finally:
            readers.MAX_PIXELS = old

    def test_other_formats_are_skipped_with_a_reason(self):
        # XISF, SER, ADV, AVI and raw are read since T-098 (test_video_convert); these remain unsupported.
        for name in ("notes.txt", "x.bin", "a.png", "b.jpg", "c.tif"):
            with self.subTest(name):
                p = self.dir / name
                p.write_bytes(b"\0" * 100)
                r = self.row(p)
                self.assertEqual((r["status"], r["reason"]["code"]), ("skipped", "unsupported-format"))
                self.assertIsNone(r["image"])

    def test_random_damage_never_escapes_as_an_exception(self):
        data = self.rng.integers(0, 65536, (40, 60), dtype=np.uint16)
        raw = bytearray(frames.write_fits(self.dir / "g.fits", data, {"EXPTIME": 3.0, "FILTER": "R"}).read_bytes())
        rng = np.random.default_rng(7)
        statuses = set()
        for i in range(120):
            bad = bytearray(raw)
            for pos in rng.integers(0, 2880 if i % 2 else len(bad), rng.integers(1, 12)):
                bad[pos] = int(rng.integers(0, 256))
            if i % 5 == 0:
                bad = bad[: int(rng.integers(0, len(bad)))]
            p = self.dir / "fuzz.fits"
            p.write_bytes(bytes(bad))
            rows = analyze.analyze_file(p, file_id="f", name="fuzz.fits", context=CTX)
            for r in rows:
                statuses.add(r["status"])
                if r["status"] != "analyzed":
                    self.assertNotEqual(r["reason"]["code"], "internal-error", r)
        self.assertIn("analyzed", statuses)
        self.assertIn("failed", statuses)


if __name__ == "__main__":
    unittest.main()
