# SPDX-License-Identifier: Apache-2.0
"""Check that every bundle ships the licence notices of every package bundled into it (T-123).

    tools/check_notices.py [--root DIR]

Run after `npm --prefix api run build` and `npm --prefix site run build` (tools/ci.sh does). The bundles are
api/dist/<handler>/index.mjs (notices: THIRD-PARTY-NOTICES.txt next to it) and site/dist (notices:
third-party-notices.txt, served at /third-party-notices.txt). For each, the build left build/notices/<id>.json
(api-<handler>, site) with the raw list of modules the bundler put into it (tools/third-party-notices.mjs).
This script derives the packages from that list on its own (the directory after the last node_modules/, its
package.json name and version) and fails when the list is missing or older than the bundle, or when a
package has no `name@version` entry in the notices file followed by a non-empty licence text.
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
RULE = "=" * 78
TEXT_RULE = "-" * 78


def package_dir(module: str) -> Path | None:
    """The package root of a bundled file (the directory after the last node_modules/), or None."""
    parts = Path(module).parts
    if "node_modules" not in parts:
        return None
    i = len(parts) - 1 - parts[::-1].index("node_modules")
    n = 2 if i + 1 < len(parts) and parts[i + 1].startswith("@") else 1
    if i + n >= len(parts):
        return None
    return Path(*parts[: i + 1 + n])


def bundled_packages(modules: list[str]) -> tuple[set[str], list[str]]:
    """({"name@version"}, errors) for the modules of one bundle."""
    found: set[str] = set()
    errors: list[str] = []
    for d in sorted({p for p in map(package_dir, modules) if p is not None}):
        try:
            pkg = json.loads((d / "package.json").read_text(encoding="utf-8"))
            found.add(f"{pkg['name']}@{pkg['version']}")
        except (OSError, ValueError, KeyError) as e:
            errors.append(f"{d}: cannot read package.json ({e})")
    return found, errors


def documented_packages(notices: str) -> set[str]:
    """The `name@version` entries of a notices file whose section has a non-empty licence text."""
    out: set[str] = set()
    for section in notices.split(RULE)[1:]:
        head, sep, text = section.partition(TEXT_RULE)
        if not sep or not text.strip():
            continue
        for line in head.splitlines():
            if line and not line[0].isspace():
                out.add(line.strip())
    return out


def bundles(root: Path) -> list[tuple[str, Path, Path]]:
    """(id, bundle file, notices file) for every bundle in the build output."""
    out = [(f"api-{d.name}", d / "index.mjs", d / "THIRD-PARTY-NOTICES.txt")
           for d in sorted((root / "api" / "dist").glob("*")) if (d / "index.mjs").is_file()]
    site = root / "site" / "dist"
    if (site / "index.html").is_file():
        out.append(("site", site / "index.html", site / "third-party-notices.txt"))
    return out


def check(root: Path) -> tuple[list[str], int]:
    """(errors, number of bundles checked)."""
    found = bundles(root)
    if not found:
        return ["no bundles found: build api and site first (api/dist/*/index.mjs, site/dist/index.html)"], 0
    errors: list[str] = []
    for bundle_id, bundle, notices_file in found:
        lst = root / "build" / "notices" / f"{bundle_id}.json"
        if not lst.is_file():
            errors.append(f"{bundle_id}: {lst.relative_to(root)} is missing (the build did not generate notices)")
            continue
        if lst.stat().st_mtime < bundle.stat().st_mtime:
            errors.append(f"{bundle_id}: {lst.relative_to(root)} is older than {bundle.relative_to(root)}")
            continue
        data = json.loads(lst.read_text(encoding="utf-8"))
        if Path(data["notices"]).resolve() != notices_file.resolve():
            errors.append(f"{bundle_id}: notices written to {data['notices']}, expected {notices_file}")
            continue
        if not notices_file.is_file():
            errors.append(f"{bundle_id}: {notices_file.relative_to(root)} is missing")
            continue
        packages, errs = bundled_packages(data["modules"])
        errors += [f"{bundle_id}: {e}" for e in errs]
        documented = documented_packages(notices_file.read_text(encoding="utf-8"))
        for p in sorted(packages - documented):
            errors.append(f"{bundle_id}: {p} is bundled but has no entry with licence text in "
                          f"{notices_file.relative_to(root)}")
    return errors, len(found)


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--root", type=Path, default=ROOT, help="repository root (default: this checkout)")
    args = ap.parse_args(argv)
    errors, n = check(args.root.resolve())
    for e in errors:
        print(f"error: {e}")
    if errors:
        print(f"notices: {len(errors)} problem(s)")
        return 1
    print(f"notices: {n} bundles, every bundled package has its licence text")
    return 0


if __name__ == "__main__":
    sys.exit(main())
