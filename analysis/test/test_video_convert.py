# SPDX-License-Identifier: Apache-2.0
"""Videos and conversions (T-098; docs/design/frame-analysis.md §3): our SER and ADV v2 readers (frames, byte order,
colour, timestamps, status channel; malformed and randomly damaged files always end in a row with a reason, never
an exception or a hang), video rows (statistics of sampled frames), and the siril-cli and ffmpeg conversions
through stub programs (success, every failure path, scratch cleanup, originals untouched). Where the real
siril-cli or ffmpeg is installed, the conversions also run through them."""
from __future__ import annotations

import hashlib
import re
import shutil
import struct
import subprocess  # nosec B404: runs the installed siril-cli only to read its version
import sys
import tempfile
import time
import unittest
from pathlib import Path

import numpy as np
from astropy.io import fits

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from converter_stub import ConverterStub, probe_json  # noqa: E402
from frame_analysis import adv, analyze, convert, readers, ser  # noqa: E402
from synth import adv as wadv  # noqa: E402
from synth import avi as wavi  # noqa: E402
from synth import dng, frames, xisf  # noqa: E402
from synth import ser as wser  # noqa: E402

T0 = 1_780_000_000.0  # a capture start, Unix seconds


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)
        self.scratch = self.dir / "scratch"
        self.scratch.mkdir()
        self.rng = np.random.default_rng(98)

    def tearDown(self):
        self.tmp.cleanup()

    def ctx(self, **kw) -> analyze.Context:
        return analyze.Context(solver=None, scratch=self.scratch, **kw)

    def rows(self, path: Path, category: str | None = None, name: str | None = None, **kw) -> list[dict]:
        context = kw.pop("context", None) or self.ctx()
        return analyze.analyze_file(path, file_id="f", name=name or path.name, context=context, category=category,
                                    **kw)

    def one(self, path: Path, category: str | None = None, **kw) -> dict:
        (r,) = self.rows(path, category, **kw)
        return r

    def assert_failed(self, row: dict, *codes: str) -> None:
        self.assertIn(row["status"], ("failed", "skipped"), row)
        self.assertIn(row["reason"]["code"], codes, row)
        self.assertIsNone(row["image"])

    def video_frames(self, n: int, h: int = 48, w: int = 64, dtype=np.uint16, high: int = 4096) -> np.ndarray:
        return self.rng.integers(0, high, (n, h, w), dtype=dtype)


# ------------------------------------------------------------------------------------------------ SER


class SerTest(Base):
    def video(self, path: Path, **kw) -> readers.Video:
        return ser.SerReader().video(path, readers.ReadOptions(**kw))

    def test_frames_sampling_and_timestamps(self):
        fr = self.video_frames(250)
        stamps = [wser.ticks(T0 + i / 50) for i in range(250)]
        p = wser.write(self.dir / "a.ser", fr, depth=12, timestamps=stamps)
        v = self.video(p)
        got = list(v.samples())
        self.assertEqual(v.sample_every, 100)
        self.assertEqual(len(got), 3)
        for k, f in enumerate(got):
            np.testing.assert_array_equal(f.pixels, fr[100 * k].astype(np.float32))
            self.assertEqual((f.saturation, f.format), (4095.0, "ser"))
        info = v.info()
        self.assertEqual((info.frames, info.frames_from_header, info.timestamps, info.time_source),
                         (250, 250, "present", "ser-trailer"))
        self.assertAlmostEqual(info.frame_rate_from_timestamps, 50.0, places=3)
        self.assertAlmostEqual(info.duration_seconds, 249 / 50, places=4)

    def test_long_videos_sample_at_most_max_samples(self):
        p = wser.write(self.dir / "long.ser", self.video_frames(1000, 8, 8))
        v = self.video(p, max_samples=4)
        self.assertEqual(v.sample_every, 250)
        self.assertEqual(len(list(v.samples())), 4)

    def test_byte_order_is_decided_from_the_data(self):
        fr = self.video_frames(3)
        smooth = (np.add.outer(np.arange(48), np.arange(64)) * 300 + 1000).astype(np.uint16)
        smooth3 = np.stack([smooth + k for k in range(3)])
        cases = [
            # (frames, depth, LittleEndian field, data written big-endian)
            (fr, 12, 0, False),   # 12-bit little-endian, field 0 as many programs write it
            (fr, 12, 1, True),    # 12-bit big-endian despite the field
            (smooth3, 16, 0, False),  # 16-bit: the smooth order wins
            (smooth3, 16, 1, True),
        ]
        for data, depth, field, big in cases:
            with self.subTest(depth=depth, field=field, big=big):
                p = wser.write(self.dir / "e.ser", data, depth=depth, little_endian_field=field, big_endian_data=big)
                (f,) = list(self.video(p).samples())
                np.testing.assert_array_equal(f.pixels, data[0].astype(np.float32))

    def test_colour_layouts(self):
        mosaic = self.video_frames(2)
        p = wser.write(self.dir / "b.ser", mosaic, color="GRBG")
        (f,) = list(self.video(p).samples())
        self.assertEqual((f.color, f.cfa_pattern, f.color_method), ("cfa", "GRBG", "format"))
        rgb = self.rng.integers(0, 256, (2, 20, 30, 3), dtype=np.uint8)
        for order in ("RGB", "BGR"):
            with self.subTest(order=order):
                p = wser.write(self.dir / "c.ser", rgb, color=order)
                (f,) = list(self.video(p).samples())
                self.assertEqual(f.color, "rgb")
                np.testing.assert_array_equal(f.pixels, rgb[0].transpose(2, 0, 1).astype(np.float32))

    def test_timestamp_states(self):
        fr = self.video_frames(4, 8, 8)
        cases = {
            "present": [wser.ticks(T0 + i) for i in range(4)],
            "partial": [wser.ticks(T0), 0, wser.ticks(T0 + 2), wser.ticks(T0 + 3)],
            "invalid": [wser.ticks(T0 + 3), wser.ticks(T0 + 1), wser.ticks(T0 + 2), wser.ticks(T0 + 4)],
            "none": [0, 0, 0, 0],
        }
        for state, stamps in cases.items():
            with self.subTest(state=state):
                v = self.video(wser.write(self.dir / "t.ser", fr, timestamps=stamps))
                list(v.samples())
                self.assertEqual(v.info().timestamps, state)
        v = self.video(wser.write(self.dir / "n.ser", fr))
        list(v.samples())
        self.assertEqual((v.info().timestamps, v.info().time_source), ("none", "none"))

    def test_truncated_files_count_only_whole_frames(self):
        p = wser.write(self.dir / "t.ser", self.video_frames(10, 8, 8), timestamps=[wser.ticks(T0 + i) for i in range(10)])
        raw = p.read_bytes()
        p.write_bytes(raw[: 178 + 8 * 8 * 2 * 6 + 5])
        v = self.video(p, sample_every=1)
        self.assertEqual(len(list(v.samples())), 6)
        info = v.info()
        self.assertEqual((info.frames, info.frames_from_header, info.timestamps), (6, 10, "none"))

    def test_malformed_headers_fail_with_a_reason(self):
        good = wser.write(self.dir / "g.ser", self.video_frames(2, 8, 8)).read_bytes()

        def patch(offset: int, value: int) -> bytes:
            b = bytearray(good)
            struct.pack_into("<i", b, offset, value)
            return bytes(b)

        cases = {
            "not-ser": (b"NOT-A-SER-FILE" + good[14:], {"unreadable"}),
            "short": (good[:100], {"truncated"}),
            "color": (patch(18, 55), {"unsupported-layout"}),
            "width": (patch(26, -4), {"unreadable"}),
            "huge": (patch(26, 1 << 30), {"too-large"}),
            "depth": (patch(34, 40), {"unreadable"}),
            "count": (patch(38, -1), {"unreadable"}),
            "no-frames": (patch(38, 1 << 30)[:178], {"truncated"}),
        }
        for name, (data, codes) in cases.items():
            with self.subTest(name):
                p = self.dir / "m.ser"
                p.write_bytes(data)
                self.assert_failed(self.one(p, "science"), *codes)

    def test_random_damage_never_escapes(self):
        fr = self.video_frames(5, 16, 16)
        raw = wser.write(self.dir / "g.ser", fr, timestamps=[wser.ticks(T0 + i) for i in range(5)]).read_bytes()
        _fuzz(self, raw, "fuzz.ser", header=178)


# ------------------------------------------------------------------------------------------------ ADV


class AdvTest(Base):
    def video(self, path: Path, **kw) -> readers.Video:
        return adv.AdvReader().video(path, readers.ReadOptions(**kw))

    def test_frames_timestamps_and_status_channel(self):
        fr = self.video_frames(250)
        utc = [T0 + i / 25 for i in range(250)]
        fix = [3] * 200 + [0] * 50
        p = wadv.AdvVideo(fr, camera_bpp=12, utc_seconds=utc, gps_fix=fix, calibration_frames=3).write(
            self.dir / "a.adv")
        v = self.video(p)
        got = list(v.samples())
        self.assertEqual(len(got), 3)
        for k, f in enumerate(got):
            np.testing.assert_array_equal(f.pixels, fr[100 * k].astype(np.float32))
        self.assertEqual(got[0].saturation, 4095.0)
        info = v.info()
        self.assertEqual((info.frames, info.frames_from_header, info.timestamps, info.time_source),
                         (250, 250, "present", "adv-utc"))
        self.assertAlmostEqual(info.frame_rate_from_timestamps, 25.0, places=3)
        self.assertEqual((info.status_channel, info.gps_fix_frames), (True, 200))

    def test_pixel_layouts(self):
        fr16 = self.video_frames(2)
        fr8 = self.video_frames(2, dtype=np.uint8, high=256)
        rgb = self.rng.integers(0, 256, (2, 48, 64, 3), dtype=np.uint8)
        cases = [
            (wadv.AdvVideo(fr16), fr16[0]),
            (wadv.AdvVideo(fr16, big_endian=True), fr16[0]),
            (wadv.AdvVideo(fr8, bpp=8, camera_bpp=8), fr8[0]),
            (wadv.AdvVideo(fr16, layout="12BIT-IMAGE-PACKED", bpp=12, camera_bpp=12), fr16[0]),
            (wadv.AdvVideo(fr16[:, :7, :9], layout="12BIT-IMAGE-PACKED", bpp=12, camera_bpp=12), fr16[0, :7, :9]),
            (wadv.AdvVideo(rgb, layout="8BIT-COLOR-IMAGE", bpp=8, camera_bpp=8, bayer="RGB"), rgb[0].transpose(2, 0, 1)),
            (wadv.AdvVideo(rgb, layout="8BIT-COLOR-IMAGE", bpp=8, camera_bpp=8, bayer="BGR"), rgb[0].transpose(2, 0, 1)),
        ]
        for i, (video, want) in enumerate(cases):
            with self.subTest(i=i, layout=video.layout):
                (f, *_) = list(self.video(video.write(self.dir / "l.adv")).samples())
                np.testing.assert_array_equal(f.pixels, want.astype(np.float32))
        (f, *_) = list(self.video(wadv.AdvVideo(fr16, bayer="RGGB").write(self.dir / "c.adv")).samples())
        self.assertEqual((f.color, f.cfa_pattern, f.color_method), ("cfa", "RGGB", "format"))
        (f, *_) = list(self.video(wadv.AdvVideo(fr16, max_pixel_value=1023).write(self.dir / "m.adv")).samples())
        self.assertEqual(f.saturation, 1023.0)

    def test_unpack12_matches_the_specification_example(self):
        np.testing.assert_array_equal(adv.unpack12(bytes([0x12, 0x3A, 0xBC]), 2), [0x123, 0xABC])

    def test_an_interrupted_recording_without_an_index_is_walked(self):
        fr = self.video_frames(7)
        p = wadv.AdvVideo(fr, with_index=False, calibration_frames=2, utc_seconds=[T0 + i for i in range(7)]).write(
            self.dir / "i.adv")
        v = self.video(p, sample_every=1)
        got = list(v.samples())
        self.assertEqual(len(got), 7)
        np.testing.assert_array_equal(got[6].pixels, fr[6].astype(np.float32))
        self.assertEqual(v.info().timestamps, "present")
        # A recording cut off inside its last frame keeps the frames before it.
        raw = p.read_bytes()
        p.write_bytes(raw[: len(raw) - 3000])
        v = self.video(p, sample_every=1)
        self.assertEqual(len(list(v.samples())), 6)

    def test_unsupported_variants_say_why(self):
        fr = self.video_frames(2)
        p = wadv.AdvVideo(fr, compression="QUICKLZ").write(self.dir / "q.adv")
        self.assert_failed(self.one(p, "science"), "unsupported-layout")
        raw = bytearray(wadv.AdvVideo(fr).write(self.dir / "v.adv").read_bytes())
        raw[4] = 1
        p.write_bytes(bytes(raw))
        self.assert_failed(self.one(p, "science"), "unsupported-format")
        raw[4] = 2
        raw[0] = 0
        p.write_bytes(bytes(raw))
        self.assert_failed(self.one(p, "science"), "unreadable")

    def test_site_metadata_is_never_read(self):
        fr = self.video_frames(3)
        video = wadv.AdvVideo(fr, utc_seconds=[T0 + i for i in range(3)])
        video.metadata = {"LATITUDE": "47.123456", "LONGITUDE": "-122.654321", "OBSERVER": "Someone Private"}
        r = self.one(video.write(self.dir / "s.adv"), "science")
        self.assertEqual(r["status"], "analyzed")
        text = repr(r)
        for secret in ("47.123456", "122.654321", "Someone Private"):
            self.assertNotIn(secret, text)

    def test_random_damage_never_escapes(self):
        fr = self.video_frames(4, 16, 16)
        raw = wadv.AdvVideo(fr, utc_seconds=[T0 + i for i in range(4)], gps_fix=[2] * 4).write(
            self.dir / "g.adv").read_bytes()
        _fuzz(self, raw, "fuzz.adv", header=400)

    def test_hostile_counts_and_offsets_are_bounded(self):
        raw = bytearray(wadv.AdvVideo(self.video_frames(2, 8, 8)).write(self.dir / "g.adv").read_bytes())
        index_at = struct.unpack_from("<Q", raw, 9)[0]
        cases = []
        b = bytearray(raw)
        struct.pack_into("<Q", b, 9, 2**63)  # index far past the end → walked instead
        cases.append(("index-offset", bytes(b), "analyzed"))
        b = bytearray(raw)
        block = index_at + struct.unpack_from("<I", raw, index_at + 1)[0]
        struct.pack_into("<I", b, block, 0xFFFFFFFF)  # an index claiming 4 billion frames → walked instead
        cases.append(("index-count", bytes(b), "analyzed"))
        b = bytearray(raw)
        image_cfg = raw.find(b"\x02" + struct.pack("<II", 8, 8))  # IMAGE section: version, width, height
        self.assertGreater(image_cfg, 0)
        struct.pack_into("<I", b, image_cfg + 1, 1 << 30)  # IMAGE width
        cases.append(("width", bytes(b), "skipped"))  # too-large: skipped with its reason
        for name, data, status in cases:
            with self.subTest(name):
                p = self.dir / "h.adv"
                p.write_bytes(data)
                start = time.monotonic()
                r = self.one(p, "science")
                self.assertLess(time.monotonic() - start, 10)
                self.assertEqual(r["status"], status, r["reason"])
                if status != "analyzed":
                    self.assertEqual(r["reason"]["code"], "too-large")


def _fuzz(test: Base, raw: bytes, name: str, *, header: int) -> None:
    """120 damaged copies (bytes changed, mostly in the header; some cut short): every one ends in rows, none in an
    internal error, and each finishes quickly."""
    rng = np.random.default_rng(7)
    statuses = set()
    for i in range(120):
        bad = bytearray(raw)
        for pos in rng.integers(0, min(header, len(bad)) if i % 2 else len(bad), rng.integers(1, 10)):
            bad[pos] = int(rng.integers(0, 256))
        if i % 5 == 0:
            bad = bad[: int(rng.integers(0, len(bad)))]
        p = test.dir / name
        p.write_bytes(bytes(bad))
        start = time.monotonic()
        for r in test.rows(p, "science"):
            statuses.add(r["status"])
            if r["status"] != "analyzed":
                test.assertNotEqual(r["reason"]["code"], "internal-error", r)
        test.assertLess(time.monotonic() - start, 10)
    test.assertIn("analyzed", statuses)
    test.assertIn("failed", statuses)


# ------------------------------------------------------------------------------------------------ video rows


class VideoRowTest(Base):
    def test_a_star_video_is_one_row_with_medians_of_its_sampled_frames(self):
        scene, _ = frames.stars(128, 160, n=15, fwhm=3.5, noise=0.0, seed=3)
        rng = np.random.default_rng(5)
        fr = np.stack([np.clip(np.rint(scene + rng.normal(0, 10, scene.shape)), 0, 65535) for _ in range(300)]
                      ).astype(np.uint16)
        p = wser.write(self.dir / "occ.ser", fr, timestamps=[wser.ticks(T0 + i / 30) for i in range(300)])
        r = self.one(p, "science", group="Occultation")
        self.assertEqual((r["status"], r["format"], r["frameType"], r["part"], r["index"]),
                         ("analyzed", "ser", "science", None, None))
        self.assertEqual(r["video"], {
            "frames": 300, "framesFromHeader": 300, "sampleEvery": 100, "sampledFrames": 3, "timestamps": "present",
            "timeSource": "ser-trailer", "frameRateFromTimestamps": r["video"]["frameRateFromTimestamps"],
            "frameRateFromHeader": None, "durationSeconds": r["video"]["durationSeconds"], "statusChannel": None,
            "gpsFixFrames": None})
        self.assertAlmostEqual(r["video"]["frameRateFromTimestamps"], 30.0, places=2)
        self.assertAlmostEqual(r["science"]["fwhmPx"], 3.5, delta=0.15)
        self.assertGreaterEqual(r["science"]["starCount"], 12)
        self.assertIsInstance(r["science"]["starCount"], int)
        self.assertEqual(r["science"]["solve"]["reason"]["code"], "no-hints")
        self.assertIsNone(r["stack"])

    def test_video_type_is_decided_once_by_name(self):
        fr = np.stack([frames.dark(64, 64, seed=k)[0] for k in range(3)])
        r = self.one(wser.write(self.dir / "dark_001.ser", fr), None)
        self.assertEqual((r["frameType"], r["typeMethod"]), ("dark", "name"))
        self.assertEqual(r["video"]["sampledFrames"], 1)

    def test_zip_entries_use_the_same_readers(self):
        import zipfile
        mef = self.dir / "m.fits"
        a = frames.bias(16, 16)
        fits.HDUList([fits.PrimaryHDU(a), fits.ImageHDU(a)]).writeto(mef)
        video = wser.write(self.dir / "v.ser", self.video_frames(3, 16, 16))
        z = self.dir / "a.zip"
        with zipfile.ZipFile(z, "w") as zf:
            zf.write(mef, "bias/m.fits")
            zf.write(video, "dark/v.ser")
        with open(z, "rb") as fp:
            rows = list(analyze.analyze_zip(fp, z.stat().st_size, file_id="f", context=self.ctx()))
        self.assertEqual([(r["entry"], r["part"], r["frameType"], r["format"]) for r in rows],
                         [("bias/m.fits", "HDU 0", "bias", "fits"), ("bias/m.fits", "HDU 1", "bias", "fits"),
                          ("dark/v.ser", None, "dark", "ser")])
        self.assertEqual(rows[2]["video"]["frames"], 3)
        self.assertEqual(list(self.scratch.iterdir()), [])

    def test_summary_counts_videos(self):
        from frame_analysis import summary
        r = self.one(wser.write(self.dir / "v.ser", self.video_frames(3)), "dark")
        self.assertEqual(summary.summarize([r])["videos"], 1)


# ------------------------------------------------------------------------------------------------ siril-cli


def _siril_version() -> tuple[int, int]:
    exe = shutil.which("siril-cli")
    if not exe:
        return (0, 0)
    try:
        out = subprocess.run([exe, "--version"], capture_output=True, timeout=30, check=False,  # nosec B603
                             stdin=subprocess.DEVNULL).stdout.decode(errors="replace")
    except (OSError, subprocess.TimeoutExpired):
        return (0, 0)
    m = re.search(r"(\d+)\.(\d+)", out)
    return (int(m.group(1)), int(m.group(2))) if m else (0, 0)


class SirilTest(Base):
    def stub(self, **siril) -> analyze.Context:
        self.converters = ConverterStub(self.dir, siril_cli=siril)
        return self.ctx(converters=convert.Converters(siril=self.converters.path("siril-cli"),
                                                       siril_timeout_s=siril.pop("timeout", 30)))

    def prepared(self, data: np.ndarray, header: dict | None = None) -> str:
        p = self.dir / "prepared.fits"
        h = fits.Header()
        for k, v in (header or {}).items():
            h[k] = v
        fits.PrimaryHDU(data, header=h).writeto(p, overwrite=True)
        return str(p)

    def xisf_file(self) -> Path:
        p = self.dir / "M 42; rm -rf ~.xisf"  # a hostile name never reaches the script
        xisf.write(p, [xisf.Image(frames.bias(40, 60))])
        return p

    def test_xisf_is_converted_in_scratch_and_cleaned_up(self):
        rgb = np.stack([frames.bias(40, 60, seed=k) for k in range(3)])
        ctx = self.stub(fits=self.prepared(rgb, {"ROWORDER": "BOTTOM-UP"}))
        src = self.xisf_file()
        before = hashlib.sha256(src.read_bytes()).hexdigest()
        r = self.one(src, "flat", context=ctx)
        self.assertEqual((r["status"], r["format"], r["conversion"]), ("analyzed", "xisf", "siril-cli"))
        self.assertEqual(r["color"]["layout"], "rgb")
        self.assertEqual(r["color"]["method"], "conversion")
        rec = self.converters.record("siril-cli")
        self.assertEqual(rec["script"], "requires 1.2.0\nsetext fits\nload input.xisf\nsave output\n")
        self.assertEqual(rec["inputs"], ["input.xisf"])
        self.assertTrue(rec["input_is_link"])
        self.assertEqual(rec["argv"][0:1], ["-d"])
        self.assertEqual(hashlib.sha256(src.read_bytes()).hexdigest(), before)  # the original is untouched
        self.assertEqual(list(self.scratch.iterdir()), [])  # the temporary FITS is gone

    def test_dslr_raw_becomes_a_cfa_mosaic(self):
        raw = frames.cfa_stars(256, 384, fwhm=5.0)
        ctx = self.stub(fits=self.prepared(raw[::-1], {"BAYERPAT": "RGGB", "ROWORDER": "BOTTOM-UP"}))
        src = self.dir / "IMG_0001.CR2"
        src.write_bytes(b"not really a raw file: the stub converts")
        r = self.one(src, "science", context=ctx)
        self.assertEqual((r["status"], r["format"], r["conversion"]), ("analyzed", "raw", "siril-cli"))
        # BAYERPAT is for the top-down image; the stored rows are bottom-up with an even height: rows swap.
        self.assertEqual(r["color"], {"layout": "cfa", "pattern": "GBRG", "method": "conversion",
                                      "measuredOn": "superpixel"})
        self.assertAlmostEqual(r["science"]["fwhmPx"], 5.0, delta=0.15)
        self.assertEqual(self.converters.record("siril-cli")["inputs"], ["input.cr2"])
        # A zip entry is extracted under a neutral name; the logical name still picks the extension.
        entry = self.dir / "entry-3"
        entry.write_bytes(b"x")
        r = analyze.analyze_file(entry, file_id="f", name="shot.NEF", context=ctx, category="science")[0]
        self.assertEqual(self.converters.record("siril-cli")["inputs"], ["input.nef"])

    def test_failures_map_to_reasons(self):
        good = self.prepared(frames.bias(16, 16))
        garbage = self.dir / "garbage.fits"
        garbage.write_bytes(b"this is not FITS" * 300)
        cases = [
            ({"exit": 1, "fits": good}, "conversion-failed"),
            ({"exit": 0}, "conversion-failed"),  # no output
            ({"exit": 0, "fits": str(garbage)}, "conversion-failed"),
            ({"sleep": 3, "timeout": 0.5}, "timeout"),
        ]
        for cfg, code in cases:
            with self.subTest(cfg=cfg):
                r = self.one(self.xisf_file(), "bias", context=self.stub(**cfg))
                self.assert_failed(r, code)
                self.assertEqual(list(self.scratch.iterdir()), [])
        missing = self.ctx(converters=convert.Converters(siril=str(self.dir / "no-such-siril")))
        self.assert_failed(self.one(self.xisf_file(), "bias", context=missing), "converter-missing")

    @unittest.skipUnless(shutil.which("siril-cli"), "siril-cli is not installed")
    def test_real_siril_converts_a_synthetic_dng(self):
        cfa = frames.cfa_stars(128, 192, fwhm=5.0, seed=8)
        src = self.dir / "synthetic.dng"
        dng.write(src, cfa, pattern="RGGB")
        r = self.one(src, "science")
        self.assertEqual((r["status"], r["conversion"], r["color"]["layout"]), ("analyzed", "siril-cli", "cfa"),
                         r["reason"])
        self.assertEqual(r["image"]["median"], float(np.median(cfa)))
        self.assertEqual(list(self.scratch.iterdir()), [])

    @unittest.skipUnless(shutil.which("siril-cli") and _siril_version() >= (1, 4), "needs siril-cli 1.4 (XISF)")
    def test_real_siril_converts_a_synthetic_xisf(self):
        data = frames.bias(40, 60)
        src = self.dir / "b.xisf"
        xisf.write(src, [xisf.Image(data, codec="zlib", shuffle=True)])
        r = self.one(src, "bias")
        self.assertEqual(r["status"], "analyzed", r["reason"])
        self.assertEqual(r["image"]["median"], float(np.median(data)))


# ------------------------------------------------------------------------------------------------ ffmpeg


class AviTest(Base):
    def stub(self, probe: dict | None = None, mpeg: dict | None = None, **kw) -> analyze.Context:
        self.converters = ConverterStub(self.dir, ffprobe=probe or {}, ffmpeg=mpeg or {})
        return self.ctx(converters=convert.Converters(ffprobe=self.converters.path("ffprobe"),
                                                       ffmpeg=self.converters.path("ffmpeg"), **kw))

    def raw(self, data: np.ndarray) -> str:
        p = self.dir / "frames.raw"
        p.write_bytes(np.ascontiguousarray(data).tobytes())
        return str(p)

    def avi(self) -> Path:
        p = self.dir / "occ.avi"
        p.write_bytes(b"RIFF....AVI ")  # the stubs don't read it
        return p

    def test_grey_video_through_ffmpeg(self):
        fr = self.video_frames(250, dtype=np.uint8, high=256)
        ctx = self.stub({"stdout": probe_json(64, 48, "yuyv422", 250)}, {"raw": self.raw(fr)})
        r = self.one(self.avi(), "dark", context=ctx)
        self.assertEqual((r["status"], r["format"], r["conversion"]), ("analyzed", "avi", "ffmpeg"), r["reason"])
        self.assertEqual(r["video"]["frames"], 250)
        self.assertEqual((r["video"]["sampleEvery"], r["video"]["sampledFrames"]), (100, 3))
        self.assertEqual((r["video"]["timestamps"], r["video"]["timeSource"]), ("none", "none"))
        self.assertEqual(r["video"]["frameRateFromHeader"], 25.0)
        self.assertIsNone(r["video"]["frameRateFromTimestamps"])
        argv = self.converters.record("ffmpeg")["argv"]
        self.assertEqual(argv[:5], ["-nostdin", "-v", "error", "-f", "avi"])
        self.assertEqual(argv[argv.index("-pix_fmt") + 1], "gray")
        self.assertTrue(argv[argv.index("-i") + 1].startswith("file:/"))
        self.assertEqual(self.converters.record("ffprobe")["argv"][2:4], ["-f", "avi"])

    def test_rgb_and_deep_video(self):
        rgb = self.rng.integers(0, 256, (3, 48, 64, 3), dtype=np.uint8)
        ctx = self.stub({"stdout": probe_json(64, 48, "bgr24")}, {"raw": self.raw(rgb)})
        r = self.one(self.avi(), "science", context=ctx)
        self.assertEqual(r["color"]["layout"], "rgb")
        self.assertEqual(r["video"]["frames"], 3)
        self.assertIsNone(r["video"]["framesFromHeader"])
        deep = self.rng.integers(0, 4096, (2, 48, 64), dtype=np.uint16).astype("<u2")
        ctx = self.stub({"stdout": probe_json(64, 48, "gray12le", 2)}, {"raw": self.raw(deep)})
        r = self.one(self.avi(), "bias", context=ctx)
        self.assertEqual(r["image"]["median"], float(np.median(deep[0])))
        self.assertEqual(self.converters.record("ffmpeg")["argv"][-2], "gray16le")

    def test_pixel_format_choice(self):
        for fmt, out in (("gray", "gray"), ("y800", "gray"), ("pal8", "gray"), ("yuv420p", "gray"),
                         ("yuv420p10le", "gray16le"), ("gray16be", "gray16le"), ("rgb24", "rgb24"),
                         ("bgra", "rgb24"), ("rgb48le", "rgb48le"), ("bgr48be", "rgb48le"), ("weird", "gray")):
            self.assertEqual(convert.output_format(fmt)[0], out, fmt)

    def test_failures_map_to_reasons(self):
        fr = self.video_frames(3, dtype=np.uint8, high=256)
        probe = probe_json(64, 48, "gray", 3)
        cases = [
            ({"exit": 1}, {"raw": self.raw(fr)}, {}, "conversion-failed"),
            ({"stdout": "{not json"}, {}, {}, "conversion-failed"),
            ({"stdout": probe_json(0, 48, "gray")}, {}, {}, "conversion-failed"),
            ({"stdout": probe_json(100000, 100000, "gray")}, {}, {}, "too-large"),
            ({"stdout": probe}, {"exit": 1}, {}, "conversion-failed"),  # nothing decoded
            ({"stdout": probe}, {"raw": self.raw(fr), "sleep": 5}, {"video_timeout_s": 0.5}, "timeout"),
            ({"stdout": probe, "sleep": 3}, {}, {"probe_timeout_s": 0.5}, "timeout"),
        ]
        for probe_cfg, mpeg_cfg, kw, code in cases:
            with self.subTest(probe=probe_cfg, ffmpeg=mpeg_cfg):
                self.assert_failed(self.one(self.avi(), "science", context=self.stub(probe_cfg, mpeg_cfg, **kw)), code)
        missing = self.ctx(converters=convert.Converters(ffprobe=str(self.dir / "nope"), ffmpeg=str(self.dir / "nope")))
        self.assert_failed(self.one(self.avi(), "science", context=missing), "converter-missing")
        ctx = self.stub({"stdout": probe})
        ctx = self.ctx(converters=convert.Converters(ffprobe=self.converters.path("ffprobe"),
                                                     ffmpeg=str(self.dir / "nope")))
        self.assert_failed(self.one(self.avi(), "science", context=ctx), "converter-missing")

    @unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe"), "ffmpeg is not installed")
    def test_real_ffmpeg_decodes_a_synthetic_avi(self):
        fr = self.video_frames(5, 45, 66, dtype=np.uint8, high=256)
        p = self.dir / "v.avi"
        wavi.write(p, fr, layout="Y800")
        r = self.one(p, "bias")
        self.assertEqual(r["status"], "analyzed", r["reason"])
        self.assertEqual((r["video"]["frames"], r["image"]["width"], r["image"]["height"]), (5, 66, 45))


if __name__ == "__main__":
    unittest.main()
