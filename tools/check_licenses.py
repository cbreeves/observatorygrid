# SPDX-License-Identifier: Apache-2.0
"""License gate for every npm and Python dependency (CLAUDE.md hard rule 1).

    tools/check_licenses.py [--npm DIR]... [--python PYTHON]...

With no option it checks every package-lock.json git sees (tracked, or new and not ignored) (through license-checker-rseidelsohn, run
with npx at the pinned NPM_CHECKER_VERSION) and the Python venvs, tools/.venv, local-infra/.venv and analysis/.venv
(through pip-licenses). Every package's license must be on tools/allowed-licenses.json; an SPDX `OR` passes if
any branch is allowed, an `AND` needs every part. Unknown, missing or guessed licenses fail.
Exceptions for one package version live in tools/license-exceptions.json: "declared" is what this
script reads for the package (so the exception lapses when that changes), "license" what a person
decided it is after reading the license text, and "reason" why it is acceptable under rule 1.
The only network use is npx fetching the pinned checker into the npm cache on first use (it runs
outside every checked lockfile, so the checker's own dependencies are not checked: T-053 decision).
"""
from __future__ import annotations

import argparse
import json
import os
import re
import subprocess  # nosec B404: runs the two pinned license tools with fixed argument lists
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Sequence

ROOT = Path(__file__).resolve().parent.parent
ALLOWED_FILE = ROOT / "tools" / "allowed-licenses.json"
EXCEPTIONS_FILE = ROOT / "tools" / "license-exceptions.json"
NPM_CHECKER_VERSION = "5.0.1"  # BSD-3-Clause, checked at this version (T-053); its --version says 4.4.2
NPM_CHECKER = ("npx", "--yes", "--prefer-offline", f"license-checker-rseidelsohn@{NPM_CHECKER_VERSION}")
PIP_LICENSES = ROOT / "tools" / ".venv" / "bin" / "pip-licenses"
DEFAULT_PYTHONS = (ROOT / "tools" / ".venv" / "bin" / "python", ROOT / "local-infra" / ".venv" / "bin" / "python",
                   ROOT / "analysis" / ".venv" / "bin" / "python")

UNKNOWN = "UNKNOWN"


class LicenseError(ValueError):
    """A license string that is not a parseable SPDX expression."""


# ---------------------------------------------------------------------------------------------------
# SPDX expressions

_TOKEN = re.compile(r"\s*(\(|\)|[A-Za-z0-9.+:-]+)")


def _tokens(expr: str) -> list[str]:
    out, pos = [], 0
    expr = expr.strip()
    while pos < len(expr):
        m = _TOKEN.match(expr, pos)
        if not m:
            raise LicenseError(f"not an SPDX expression: {expr!r}")
        out.append(m.group(1))
        pos = m.end()
        while pos < len(expr) and expr[pos].isspace():
            pos += 1
    if not out:
        raise LicenseError("empty license")
    return out


def parse(expr: str):
    """Parse an SPDX expression into nested tuples: ("OR"|"AND", [children]) or a license-id string.
    `X WITH Y` stays one term, "X WITH Y", which is allowed only if listed as such."""
    toks = _tokens(expr)
    pos = 0

    def peek() -> str | None:
        return toks[pos] if pos < len(toks) else None

    def take() -> str:
        nonlocal pos
        pos += 1
        return toks[pos - 1]

    def primary():
        tok = peek()
        if tok is None:
            raise LicenseError(f"unexpected end of {expr!r}")
        if tok == "(":
            take()
            node = disjunction()
            if peek() != ")":
                raise LicenseError(f"unbalanced parentheses in {expr!r}")
            take()
            return node
        if tok == ")" or tok.upper() in ("AND", "OR", "WITH"):
            raise LicenseError(f"unexpected {tok!r} in {expr!r}")
        term = take()
        if peek() is not None and peek().upper() == "WITH":
            take()
            exc = peek()
            if exc is None or exc in "()" or exc.upper() in ("AND", "OR", "WITH"):
                raise LicenseError(f"WITH needs an exception id in {expr!r}")
            term = f"{term} WITH {take()}"
        return term

    def conjunction():
        parts = [primary()]
        while peek() is not None and peek().upper() == "AND":
            take()
            parts.append(primary())
        return parts[0] if len(parts) == 1 else ("AND", parts)

    def disjunction():
        parts = [conjunction()]
        while peek() is not None and peek().upper() == "OR":
            take()
            parts.append(conjunction())
        return parts[0] if len(parts) == 1 else ("OR", parts)

    node = disjunction()
    if pos != len(toks):
        raise LicenseError(f"unexpected {toks[pos]!r} in {expr!r}")
    return node


def evaluate(node, allowed: dict[str, str]) -> tuple[bool, set[str]]:
    """(passes, licenses relied on). `allowed` maps lower-case id -> canonical id."""
    if isinstance(node, str):
        canon = allowed.get(node.lower())
        return (True, {canon}) if canon else (False, set())
    op, parts = node
    results = [evaluate(p, allowed) for p in parts]
    if op == "AND":
        ok = all(r[0] for r in results)
        return ok, set().union(*(r[1] for r in results)) if ok else set()
    for ok, used in results:  # OR: the first allowed branch is the one relied on
        if ok:
            return True, used
    return False, set()


# ---------------------------------------------------------------------------------------------------
# Python package metadata -> SPDX

# Exact, unambiguous names that Python packages put in License metadata or classifiers.
PY_ALIASES = {
    "mit license": "MIT",
    "the mit license": "MIT",
    "mit no attribution license (mit-0)": "MIT-0",
    "apache 2.0": "Apache-2.0",
    "apache license 2.0": "Apache-2.0",
    "apache license, version 2.0": "Apache-2.0",
    "apache license version 2.0": "Apache-2.0",
    "apache-2.0 license": "Apache-2.0",
    "mozilla public license 2.0 (mpl 2.0)": "MPL-2.0",
    "isc license (iscl)": "ISC",
    "isc license": "ISC",
    "the unlicense (unlicense)": "Unlicense",
    "cc0 1.0 universal (cc0 1.0) public domain dedication": "CC0-1.0",
    "zlib/libpng license": "Zlib",
    "python software foundation license": "PSF-2.0",
    "psf license": "PSF-2.0",
    "psfl": "PSF-2.0",
}
# Names that leave the exact license open; the license file decides (see from_text).
PY_FAMILIES = {"bsd", "bsd license", "apache software license"}


def from_text(family: str, text: str) -> str | None:
    """Pin a family name ("BSD License", "Apache Software License") to one SPDX id from the
    package's license text, or None if the text doesn't settle it."""
    flat = " ".join(text.split()).lower()
    if "gnu general public" in flat or "gnu lesser general public" in flat or "gnu affero" in flat:
        return None  # a copyleft text bundled alongside: a person has to look
    if family == "apache software license":
        if "apache license" in flat and "version 2.0" in flat:
            return "Apache-2.0"
        return None
    if "redistribution and use in source and binary forms" not in flat:
        return None
    if "advertising materials" in flat:
        return "BSD-4-Clause"
    if "neither the name" in flat or "may be used to endorse or promote" in flat:
        return "BSD-3-Clause"
    return "BSD-2-Clause"


def _parses(value: str) -> bool:
    try:
        parse(value)
        return True
    except LicenseError:
        return False


def python_license(pkg: dict, text: str = "") -> str:
    """The SPDX expression for one pip-licenses (--from=all) record, or UNKNOWN. TEXT is the
    package's license files, used only to pin a declared family name (from_text)."""
    expr = (pkg.get("License-Expression") or UNKNOWN).strip()
    if expr != UNKNOWN:
        return expr
    meta = (pkg.get("License-Metadata") or UNKNOWN).strip()
    if meta != UNKNOWN and "\n" not in meta:
        low = meta.lower()
        if low in PY_ALIASES:
            return PY_ALIASES[low]
        if low in PY_FAMILIES:
            return from_text(low, text) or UNKNOWN
        if _parses(meta):  # used as declared, so a non-allowed id here fails rather than falling through
            return meta
    classifiers = [c.strip() for c in (pkg.get("License-Classifier") or UNKNOWN).split(";")]
    if classifiers == [UNKNOWN]:
        return UNKNOWN
    ids = []
    for c in classifiers:  # several classifiers: every one must hold (the conservative reading)
        low = c.lower()
        spdx = PY_ALIASES.get(low) or (from_text(low, text) if low in PY_FAMILIES else None)
        if not spdx:
            return UNKNOWN
        ids.append(spdx)
    ids = sorted(set(ids))
    return ids[0] if len(ids) == 1 else " AND ".join(ids)


# ---------------------------------------------------------------------------------------------------
# Collecting packages


@dataclass(frozen=True)
class Package:
    ecosystem: str  # "npm" or "python"
    source: str  # the lockfile directory or venv the package was found in
    name: str
    version: str
    license: str  # an SPDX expression, or UNKNOWN
    raw: str = ""  # what the metadata says, for messages


def npm_packages(directory: Path, checker: Sequence[str] = NPM_CHECKER) -> list[Package]:
    """Every installed package under DIRECTORY's node_modules, except DIRECTORY's own package."""
    root = json.loads((directory / "package.json").read_text())
    own = f"{root.get('name')}@{root.get('version')}"
    out = subprocess.run(  # nosec B603: fixed arguments, the checker pinned in NPM_CHECKER
        [*checker, "--start", str(directory), "--json", "--unknown"],
        capture_output=True, text=True, check=True,
    ).stdout
    pkgs = []
    for key, info in json.loads(out).items():
        if key == own:
            continue
        name, _, version = key.rpartition("@")
        lic = info.get("licenses")
        if isinstance(lic, list):  # legacy "licenses" arrays: every entry must hold
            lic = " AND ".join(f"({x})" for x in lic) if lic else None
        if not lic or lic.endswith("*") or "UNKNOWN" in lic.upper() or "UNLICENSED" in lic.upper():
            lic = UNKNOWN  # missing, private or only guessed from a license file
        pkgs.append(Package("npm", _rel(directory), name, version, lic))
    return pkgs


def python_packages(python: Path, pip_licenses: Path = PIP_LICENSES) -> list[Package]:
    out = subprocess.run(  # nosec B603: fixed arguments, the pinned pip-licenses from tools/.venv
        [str(pip_licenses), "--python", str(python), "--from=all", "--format=json", "--include-system"],
        capture_output=True, text=True, check=True,
    ).stdout
    purelib = subprocess.run(  # the venv's own python, a fixed one-liner
        [str(python), "-I", "-c", "import sysconfig; print(sysconfig.get_paths()['purelib'])"],
        capture_output=True, text=True, check=True,
    ).stdout.strip()
    venv = _rel(python.parent.parent)
    return [Package("python", venv, p["Name"], p["Version"],
                    python_license(p, license_text(Path(purelib), p["Name"], p["Version"])),
                    f"metadata {p.get('License-Metadata', UNKNOWN)[:60]!r}, "
                    f"classifiers {p.get('License-Classifier', UNKNOWN)!r}")
            for p in json.loads(out)]


def _norm(name: str) -> str:
    return re.sub(r"[-_.]+", "_", name).lower()


def license_text(purelib: Path, name: str, version: str) -> str:
    """The license files in NAME-VERSION.dist-info (LICENSE*, LICENCE*, COPYING*, licenses/*,
    AUTHORS files excepted), in a fixed order. pip-licenses' own pick of license files varies
    between runs, so it isn't used."""
    def key(d: Path) -> tuple[str, str]:
        dist_name, _, dist_version = d.name.removesuffix(".dist-info").rpartition("-")
        return _norm(dist_name), dist_version

    dist = next((d for d in sorted(purelib.glob("*.dist-info")) if key(d) == (_norm(name), version)), None)
    if dist is None:
        return ""
    files = [f for f in sorted(dist.rglob("*")) if f.is_file() and "author" not in f.name.lower()
             and (f.parent.name == "licenses" or f.name.upper().startswith(("LICENSE", "LICENCE", "COPYING")))]
    return "\n".join(f.read_text(errors="replace") for f in files)


def _rel(path: Path) -> str:
    try:  # abspath, not resolve: tools/.venv may be a symlink shared between worktrees
        return str(Path(os.path.abspath(path)).relative_to(ROOT))
    except ValueError:
        return str(path)


def tracked_lockfile_dirs() -> list[Path]:
    out = subprocess.run(  # nosec B603 B607: git from PATH with fixed arguments
        ["git", "ls-files", "--cached", "--others", "--exclude-standard", "--", "package-lock.json",
         "*/package-lock.json"],
        cwd=ROOT, capture_output=True, text=True, check=True,
    ).stdout
    return [ROOT / Path(line).parent for line in out.splitlines() if line]


# ---------------------------------------------------------------------------------------------------
# Checking


def load_allowed(path: Path = ALLOWED_FILE) -> tuple[dict[str, str], dict[str, str]]:
    data = json.loads(path.read_text())
    return {lic.lower(): lic for lic in data["allowed"]}, data.get("notes", {})


def load_exceptions(path: Path = EXCEPTIONS_FILE) -> list[dict]:
    entries = json.loads(path.read_text())["exceptions"]
    for e in entries:
        missing = [k for k in ("ecosystem", "package", "version", "declared", "license", "reason") if not e.get(k)]
        if missing:
            raise SystemExit(f"{path.name}: entry {e.get('package')!r} lacks {', '.join(missing)}")
    return entries


def check(packages: list[Package], allowed: dict[str, str], notes: dict[str, str],
          exceptions: list[dict]) -> tuple[list[str], list[str], list[dict]]:
    """(failures, notes, unused exceptions)."""
    failures, noted, used = [], set(), set()
    for p in packages:
        exc = next((i for i, e in enumerate(exceptions) if e["ecosystem"] == p.ecosystem
                    and e["package"].lower() == p.name.lower() and e["version"] == p.version
                    and e["declared"] == p.license), None)
        if exc is not None:
            used.add(exc)
            continue
        where = f"{p.ecosystem} {p.name}@{p.version} ({p.source})"
        if p.license == UNKNOWN:
            failures.append(f"{where}: license unknown or missing" + (f" ({p.raw})" if p.raw else ""))
            continue
        try:
            ok, relied = evaluate(parse(p.license), allowed)
        except LicenseError as err:
            failures.append(f"{where}: {err}")
            continue
        if not ok:
            failures.append(f"{where}: {p.license} is not on tools/allowed-licenses.json")
            continue
        for lic in sorted(relied):
            if lic in notes:
                noted.add(f"{where}: {lic}, {notes[lic]}")
    unused = [e for i, e in enumerate(exceptions) if i not in used]
    return failures, sorted(noted), unused


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--npm", action="append", type=Path, metavar="DIR",
                    help="a directory with package.json and installed node_modules")
    ap.add_argument("--python", action="append", type=Path, metavar="PYTHON",
                    help="a venv's python executable")
    args = ap.parse_args(argv)
    explicit = args.npm is not None or args.python is not None
    if not explicit:
        args.npm, args.python = tracked_lockfile_dirs(), list(DEFAULT_PYTHONS)
    allowed, notes = load_allowed()
    exceptions = load_exceptions()

    packages: list[Package] = []
    for d in args.npm or []:
        if not (d / "node_modules").is_dir():
            print(f"error: {_rel(d)}/node_modules is missing: run npm ci --prefix {_rel(d)}")
            return 1
        packages += npm_packages(d)
    for py in args.python or []:
        if not py.exists():
            print(f"error: {py} is missing: run tools/bootstrap-venv.sh, local-infra/bootstrap.sh and analysis/bootstrap.sh")
            return 1
        packages += python_packages(py)

    failures, noted, unused = check(packages, allowed, notes, exceptions)
    for line in noted:
        print(f"note: {line}")
    for e in unused if explicit is False else []:  # other trees or platforms may still need them
        print(f"warning: unused exception {e['ecosystem']} {e['package']}@{e['version']} (declared {e['declared']})")
    for line in failures:
        print(f"error: {line}")
    npm = sum(p.ecosystem == "npm" for p in packages)
    py = len(packages) - npm
    if failures:
        print(f"licenses: {len(failures)} of {len(packages)} packages FAILED")
        return 1
    print(f"licenses: {npm} npm + {py} python packages OK")
    return 0


if __name__ == "__main__":
    sys.exit(main())
