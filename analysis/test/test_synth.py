# SPDX-License-Identifier: Apache-2.0
"""Unit tests of the synthetic-file writers and the star-field renderer (T-079). Each writer is read
back here by an independent minimal parser, so the smoke test's pixel comparisons rest on files
known to hold exactly the intended pixels."""
from __future__ import annotations

import math
import struct
import tempfile
import unittest
import xml.etree.ElementTree as ET  # nosec B405: parses only XML this test suite just wrote
import zlib
from pathlib import Path

import numpy as np

from synth import avi, dng, starfield, xisf

NS = {"x": "http://www.pixinsight.com/xisf"}


def read_xisf(path: Path) -> list[np.ndarray]:
    raw = path.read_bytes()
    assert raw[:8] == xisf.SIGNATURE
    (length, reserved) = struct.unpack("<II", raw[8:16])
    assert reserved == 0
    root = ET.fromstring(raw[16:16 + length])  # nosec B314: our own file
    out = []
    for el in root.findall("x:Image", NS):
        width, height, channels = (int(v) for v in el.get("geometry").split(":"))
        _, pos, size = el.get("location").split(":")
        block = raw[int(pos):int(pos) + int(size)]
        dtype = {v: k for k, v in xisf.SAMPLE_FORMATS.items()}[el.get("sampleFormat")].newbyteorder("<")
        comp = el.get("compression")
        if comp:
            parts = comp.split(":")
            codec, shuffled = parts[0].removesuffix("+sh"), parts[0].endswith("+sh")
            n = int(parts[1])
            if codec == "zlib":
                block = zlib.decompress(block)
            elif codec in ("lz4", "lz4hc"):
                import lz4.block
                block = lz4.block.decompress(block, uncompressed_size=n)
            else:
                import zstandard
                block = zstandard.ZstdDecompressor().decompress(block, max_output_size=n)
            if shuffled:
                block = xisf.unshuffle_bytes(block, int(parts[2]))
            assert len(block) == n
        out.append(np.frombuffer(block, dtype=dtype).reshape(channels, height, width))
    return out


class XisfTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)
        self.rng = np.random.default_rng(1)

    def tearDown(self):
        self.tmp.cleanup()

    def test_shuffle_round_trip_keeps_a_short_tail(self):
        raw = bytes(range(23))
        self.assertEqual(xisf.unshuffle_bytes(xisf.shuffle_bytes(raw, 4), 4), raw)
        self.assertEqual(xisf.shuffle_bytes(b"\x01\x02\x03\x04", 2), b"\x01\x03\x02\x04")

    def test_every_codec_and_type_round_trips(self):
        mono = self.rng.integers(0, 65536, (7, 9), dtype=np.uint16)
        for codec in (None, *xisf.CODECS):
            for shuffle in (False, True):
                with self.subTest(codec=codec, shuffle=shuffle):
                    p = self.dir / "a.xisf"
                    xisf.write(p, [xisf.Image(mono, codec=codec, shuffle=shuffle)])
                    (got,) = read_xisf(p)
                    np.testing.assert_array_equal(got[0], mono)
        for arr in (self.rng.integers(0, 256, (5, 6), dtype=np.uint8), self.rng.random((5, 6), dtype=np.float32),
                    self.rng.integers(0, 65536, (3, 5, 6), dtype=np.uint16)):
            with self.subTest(dtype=arr.dtype, ndim=arr.ndim):
                p = self.dir / "b.xisf"
                xisf.write(p, [xisf.Image(arr)])
                (got,) = read_xisf(p)
                np.testing.assert_array_equal(got.reshape(arr.shape), arr)

    def test_header_attributes(self):
        p = self.dir / "c.xisf"
        rgb = self.rng.integers(0, 65536, (3, 4, 5), dtype=np.uint16)
        f32 = self.rng.random((4, 5), dtype=np.float32)
        xisf.write(p, [xisf.Image(rgb, codec="zstd", shuffle=True, image_id="one"), xisf.Image(f32)])
        raw = p.read_bytes()
        (length,) = struct.unpack("<I", raw[8:12])
        images = ET.fromstring(raw[16:16 + length]).findall("x:Image", NS)  # nosec B314: our own file
        self.assertEqual([i.get("geometry") for i in images], ["5:4:3", "5:4:1"])
        self.assertEqual([i.get("colorSpace") for i in images], ["RGB", "Gray"])
        self.assertEqual(images[0].get("compression"), f"zstd+sh:{rgb.nbytes}:2")
        self.assertEqual(images[1].get("bounds"), "0:1")
        self.assertEqual(images[0].get("id"), "one")
        for el in images:  # blocks start on 4096-byte boundaries, after the header
            pos = int(el.get("location").split(":")[1])
            self.assertEqual(pos % xisf.BLOCK_ALIGN, 0)
            self.assertGreaterEqual(pos, 16 + length)
        got = read_xisf(p)
        np.testing.assert_array_equal(got[0], rgb)
        np.testing.assert_array_equal(got[1][0], f32)

    def test_rejects_unknown_codec_and_type(self):
        with self.assertRaises(ValueError):
            xisf.write(self.dir / "d.xisf", [xisf.Image(np.zeros((2, 2), np.uint16), codec="bz2")])
        with self.assertRaises(ValueError):
            xisf.write(self.dir / "d.xisf", [xisf.Image(np.zeros((2, 2), np.int16))])
        with self.assertRaises(ValueError):
            xisf.write(self.dir / "d.xisf", [])


def read_tiff_tags(raw: bytes) -> dict[int, tuple[int, int, bytes]]:
    assert raw[:4] == b"II*\0"
    (ifd,) = struct.unpack("<I", raw[4:8])
    (n,) = struct.unpack("<H", raw[ifd:ifd + 2])
    sizes = {1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 10: 8}
    tags = {}
    for i in range(n):
        tag, typ, count, value = struct.unpack("<HHI4s", raw[ifd + 2 + 12 * i: ifd + 14 + 12 * i])
        nbytes = sizes[typ] * count
        data = value[:nbytes] if nbytes <= 4 else raw[struct.unpack("<I", value)[0]:][:nbytes]
        tags[tag] = (typ, count, data)
    return tags


class DngTest(unittest.TestCase):
    def test_cfa_image_and_tags(self):
        cfa = np.random.default_rng(2).integers(0, 4096, (6, 10), dtype=np.uint16)
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "x.dng"
            dng.write(p, cfa, pattern="GBRG", white_level=4095)
            raw = p.read_bytes()
        tags = read_tiff_tags(raw)
        self.assertEqual(sorted(tags), list(tags))  # TIFF requires ascending tag order
        self.assertEqual(struct.unpack("<I", tags[256][2])[0], 10)
        self.assertEqual(struct.unpack("<I", tags[257][2])[0], 6)
        self.assertEqual(struct.unpack("<H", tags[262][2][:2])[0], 32803)
        self.assertEqual(tags[33422][2], bytes([1, 2, 0, 1]))  # G B R G
        self.assertEqual(struct.unpack("<I", tags[50717][2])[0], 4095)
        self.assertEqual(tags[50706][2], bytes([1, 4, 0, 0]))
        (offset,) = struct.unpack("<I", tags[273][2])
        (count,) = struct.unpack("<I", tags[279][2])
        self.assertEqual(offset % 2, 0)
        np.testing.assert_array_equal(np.frombuffer(raw[offset:offset + count], "<u2").reshape(6, 10), cfa)

    def test_rejects_bad_input(self):
        with self.assertRaises(ValueError):
            dng.write(Path("unused.dng"), np.zeros((2, 2), np.uint8))
        with self.assertRaises(ValueError):
            dng.write(Path("unused.dng"), np.zeros((2, 2), np.uint16), pattern="RGBG2")


def read_avi(raw: bytes) -> tuple[dict, list[bytes]]:
    assert raw[:4] == b"RIFF" and raw[8:12] == b"AVI "
    assert struct.unpack("<I", raw[4:8])[0] == len(raw) - 8
    info, frames = {}, []

    def walk(start: int, end: int) -> None:
        pos = start
        while pos < end:
            fourcc, size = raw[pos:pos + 4], struct.unpack("<I", raw[pos + 4:pos + 8])[0]
            body = pos + 8
            if fourcc == b"LIST":
                walk(body + 4, body + size)
            elif fourcc == b"avih":
                info["frames"], info["width"], info["height"] = (struct.unpack("<10I", raw[body:body + 40])[i]
                                                                 for i in (4, 8, 9))
            elif fourcc == b"strf":
                info["bits"], info["compression"] = struct.unpack("<H4s", raw[body + 14:body + 20])
            elif fourcc == b"00db":
                frames.append(raw[body:body + size])
            elif fourcc == b"idx1":
                info["index"] = [struct.unpack("<4sIII", raw[body + i:body + i + 16])
                                 for i in range(0, size, 16)]
            pos = body + size + (size % 2)

    walk(12, len(raw))
    return info, frames


class AviTest(unittest.TestCase):
    def test_y800_frames_top_down(self):
        frames = np.random.default_rng(3).integers(0, 256, (3, 4, 5), dtype=np.uint8)
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "a.avi"
            avi.write(p, frames, layout="Y800")
            info, stored = read_avi(p.read_bytes())
        self.assertEqual((info["frames"], info["width"], info["height"]), (3, 5, 4))
        self.assertEqual((info["bits"], info["compression"]), (8, b"Y800"))
        self.assertEqual(len(info["index"]), 3)
        for f, s in zip(frames, stored):
            np.testing.assert_array_equal(np.frombuffer(s, np.uint8).reshape(4, 5), f)

    def test_bgr24_bottom_up_with_row_padding(self):
        frames = np.random.default_rng(4).integers(0, 256, (2, 3, 5, 3), dtype=np.uint8)
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "b.avi"
            avi.write(p, frames, layout="BGR24")
            info, stored = read_avi(p.read_bytes())
        self.assertEqual((info["bits"], info["compression"]), (24, b"\0\0\0\0"))
        row = 5 * 3 + 1  # 15 bytes padded to 16
        for f, s in zip(frames, stored):
            self.assertEqual(len(s), 3 * row)
            rows = np.frombuffer(s, np.uint8).reshape(3, row)[:, :15].reshape(3, 5, 3)
            np.testing.assert_array_equal(rows[::-1, :, ::-1], f)

    def test_rejects_unknown_layout(self):
        with self.assertRaises(ValueError):
            avi.frame_bytes(np.zeros((2, 2), np.uint8), "YUY2")


class StarfieldTest(unittest.TestCase):
    FIELD = starfield.Field(ra=132.846, dec=11.814, scale=1.35, rotation=20.0, width=400, height=300)

    def test_load_catalogue(self):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "c.csv"
            p.write_text("ra,dec,g\n132.9,11.8,7.5\n132.8,11.9,14.25\n")
            np.testing.assert_array_equal(starfield.load_catalogue(p), [[132.9, 11.8, 7.5], [132.8, 11.9, 14.25]])

    def test_wcs_center_scale_and_orientation(self):
        w = self.FIELD.wcs()
        ra, dec = w.all_pix2world([[200.5, 150.5]], 1)[0]
        self.assertAlmostEqual(ra, 132.846, places=9)
        self.assertAlmostEqual(dec, 11.814, places=9)
        self.assertAlmostEqual(math.sqrt(abs(np.linalg.det(w.wcs.cd))) * 3600, 1.35, places=9)
        self.assertLess(np.linalg.det(w.wcs.cd), 0, "east left of north: a mirrored (sky) parity")
        # +y points 20° east of north: moving up the image increases RA.
        (ra_up, dec_up), = w.all_pix2world([[200.5, 250.5]], 1)
        self.assertGreater(ra_up, ra)
        self.assertGreater(dec_up, dec)

    def test_render_places_stars_where_the_wcs_says(self):
        stars = np.array([[132.846, 11.814, 9.0], [132.86, 11.82, 11.0]])
        img = starfield.render(self.FIELD, stars, noise=0.0)
        self.assertEqual(img.dtype, np.uint16)
        self.assertEqual(img.shape, (300, 400))
        x, y = self.FIELD.wcs().all_world2pix(stars[:, 0], stars[:, 1], 0)
        for xi, yi in zip(x, y):
            yy, xx = np.unravel_index(np.argmax(img[int(yi) - 3:int(yi) + 4, int(xi) - 3:int(xi) + 4]), (7, 7))
            self.assertLessEqual(abs(int(xi) - 3 + xx - xi), 1.0)
            self.assertLessEqual(abs(int(yi) - 3 + yy - yi), 1.0)
        self.assertEqual(starfield.in_frame(self.FIELD, stars), 2)
        np.testing.assert_array_equal(starfield.render(self.FIELD, stars, seed=5),
                                      starfield.render(self.FIELD, stars, seed=5))

    def test_fits_has_no_wcs(self):
        from astropy.io import fits
        img = np.zeros((3, 4), np.uint16)
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "f.fits"
            starfield.write_fits(p, img)
            with fits.open(p) as hdul:
                header = hdul[0].header
                np.testing.assert_array_equal(hdul[0].data, img)
        for key in ("CRVAL1", "CRPIX1", "CD1_1", "RA", "DEC", "OBJCTRA"):
            self.assertNotIn(key, header)


if __name__ == "__main__":
    unittest.main()
