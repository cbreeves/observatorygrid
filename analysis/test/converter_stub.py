# SPDX-License-Identifier: Apache-2.0
"""Stand-ins for siril-cli, ffprobe and ffmpeg in tests (T-098): small Python programs that record their arguments
(and siril-cli's script and input), optionally sleep, then do what stub.json says: siril-cli copies a prepared FITS
to the output name; ffprobe prints prepared JSON; ffmpeg writes prepared raw bytes to stdout. Each exits with its
configured code. The real programs are exercised by the container smoke test (T-079) and, where installed, by
test_formats' optional real-program tests."""
from __future__ import annotations

import json
import sys
from pathlib import Path

_PROGRAM = """\
#!{python} -I
import json, os, pathlib, shutil, sys, time
here = pathlib.Path(__file__)
name = here.name
cfg = json.loads(here.with_name("stub.json").read_text())[name]
args = sys.argv[1:]
record = {{"argv": args}}
if name == "siril-cli":
    work = pathlib.Path(args[args.index("-d") + 1])
    script = pathlib.Path(args[args.index("-s") + 1])
    record["script"] = script.read_text()
    record["inputs"] = sorted(p.name for p in work.iterdir() if p.name.startswith("input"))
    record["input_is_link"] = all((work / p).is_symlink() for p in record["inputs"])
here.with_name(name + ".json").write_text(json.dumps(record))
time.sleep(cfg.get("sleep", 0))
if name == "siril-cli" and cfg.get("fits"):
    shutil.copy(cfg["fits"], work / "output.fits")
if name == "ffprobe" and cfg.get("stdout") is not None:
    sys.stdout.write(cfg["stdout"])
if name == "ffmpeg" and cfg.get("raw"):
    with open(cfg["raw"], "rb") as f:
        while True:
            chunk = f.read(65536)
            if not chunk:
                break
            os.write(1, chunk)
sys.exit(cfg.get("exit", 0))
"""

PROGRAMS = ("siril-cli", "ffprobe", "ffmpeg")


class ConverterStub:
    def __init__(self, directory: Path, **config: dict):
        self.dir = directory
        cfg = {name: dict(config.get(name.replace("-", "_"), {})) for name in PROGRAMS}
        (directory / "stub.json").write_text(json.dumps(cfg))
        for name in PROGRAMS:
            path = directory / name
            path.write_text(_PROGRAM.format(python=sys.executable))
            path.chmod(0o755)

    def path(self, name: str) -> str:
        return str(self.dir / name)

    def record(self, name: str) -> dict:
        return json.loads((self.dir / f"{name}.json").read_text())

    def ran(self, name: str) -> bool:
        return (self.dir / f"{name}.json").exists()


def probe_json(width: int, height: int, pix_fmt: str, frames: int | None = None, rate: str = "25/1") -> str:
    stream = {"width": width, "height": height, "pix_fmt": pix_fmt, "avg_frame_rate": rate, "r_frame_rate": rate}
    if frames is not None:
        stream["nb_frames"] = str(frames)
    return json.dumps({"programs": [], "streams": [stream]})
