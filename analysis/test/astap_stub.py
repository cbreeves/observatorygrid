# SPDX-License-Identifier: Apache-2.0
"""A stand-in for astap_cli in tests (T-080): a small Python program that records its arguments and the frame it
was given, optionally sleeps, writes a configured .ini next to the frame and exits with a configured code. The
real solve is T-079's container smoke test."""
from __future__ import annotations

import json
import sys
from pathlib import Path

from synth import starfield

_PROGRAM = """\
#!{python} -I
import json, pathlib, shutil, sys, time
here = pathlib.Path(__file__)
cfg = json.loads(here.with_name("stub.json").read_text())
args = sys.argv[1:]
here.with_name("argv.json").write_text(json.dumps(args))
frame = pathlib.Path(args[args.index("-f") + 1])
shutil.copy(frame, here.with_name("last.fits"))
time.sleep(cfg["sleep"])
if cfg["ini"] is not None:
    frame.with_suffix(".ini").write_text("".join(f"{{k}}={{v}}\\n" for k, v in cfg["ini"].items()))
sys.exit(cfg["exit"])
"""


class Stub:
    def __init__(self, directory: Path, *, exit_code: int = 0, ini: dict[str, str] | None = None, sleep: float = 0.0):
        self.dir = directory
        self.path = directory / "astap_cli"
        self.path.write_text(_PROGRAM.format(python=sys.executable))
        self.path.chmod(0o755)
        (directory / "stub.json").write_text(json.dumps({"exit": exit_code, "ini": ini, "sleep": sleep}))

    @property
    def argv(self) -> list[str]:
        return json.loads((self.dir / "argv.json").read_text())

    def arg(self, flag: str) -> str:
        a = self.argv
        return a[a.index(flag) + 1]

    @property
    def called(self) -> bool:
        return (self.dir / "argv.json").exists()

    @property
    def last_frame(self) -> Path:
        return self.dir / "last.fits"


def solved_ini(field: starfield.Field) -> dict[str, str]:
    """The .ini astap_cli writes for a solution equal to FIELD's true WCS."""
    w = field.wcs()
    cd = w.wcs.cd
    return {
        "PLTSOLVD": "T", "CRPIX1": f"{w.wcs.crpix[0]}", "CRPIX2": f"{w.wcs.crpix[1]}",
        "CRVAL1": f"{field.ra}", "CRVAL2": f"{field.dec}",
        "CDELT1": f"{-field.scale / 3600}", "CDELT2": f"{field.scale / 3600}",
        "CROTA1": f"{field.rotation}", "CROTA2": f"{field.rotation}",
        "CD1_1": f"{cd[0][0]}", "CD1_2": f"{cd[0][1]}", "CD2_1": f"{cd[1][0]}", "CD2_2": f"{cd[1][1]}",
        "WARNING": "",
    }

