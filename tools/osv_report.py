# SPDX-License-Identifier: Apache-2.0
"""Formats OSV-Scanner JSON for tools/security.sh and reads the last summary for tools/ci.sh (T-054).

  osv_report.py table   OSV_JSON            print package / version / advisory / severity / fixed table
  osv_report.py summary OSV_JSON            print the one-line summary (without the timestamp)
  osv_report.py last    [SECURITY_DIR]      print the `security report:` line for tools/ci.sh; always exits 0

The report is informational only: nothing here decides whether a build passes.
"""
import json
import sys
from pathlib import Path

DEFAULT_DIR = Path(__file__).resolve().parents[1] / "build" / "security"


def _fixed_versions(vuln, pkg):
    """Versions that fix `vuln` for package `pkg` (name, ecosystem), from its affected ranges."""
    fixed = []
    for aff in vuln.get("affected", []):
        p = aff.get("package", {})
        if p.get("name") != pkg.get("name") or p.get("ecosystem") != pkg.get("ecosystem"):
            continue
        for rng in aff.get("ranges", []):
            for ev in rng.get("events", []):
                if "fixed" in ev and ev["fixed"] not in fixed:
                    fixed.append(ev["fixed"])
    return fixed


def _severity(score):
    try:
        v = float(score)
    except (TypeError, ValueError):
        return "unknown" if not score else str(score)
    if v >= 9.0:
        return f"critical ({v})"
    if v >= 7.0:
        return f"high ({v})"
    if v >= 4.0:
        return f"medium ({v})"
    return f"low ({v})"


def findings(data):
    """One row per advisory group per package: (package, version, id, severity, fixed)."""
    rows = []
    seen = set()
    for res in data.get("results", []):
        for entry in res.get("packages", []):
            pkg = entry.get("package", {})
            vulns = {v.get("id"): v for v in entry.get("vulnerabilities", [])}
            for grp in entry.get("groups", []):
                ids = grp.get("ids", [])
                fixed = []
                for i in ids:
                    for f in _fixed_versions(vulns.get(i, {}), pkg):
                        if f not in fixed:
                            fixed.append(f)
                key = (pkg.get("name"), pkg.get("version"), ids[0] if ids else "")
                if key in seen:  # the same package in two lockfiles is listed once
                    continue
                seen.add(key)
                rows.append((pkg.get("name", "?"), pkg.get("version", "?"), ", ".join(ids[:2]),
                             _severity(grp.get("max_severity")), ", ".join(fixed) or "none known"))
    rows.sort(key=lambda r: (-_score(r[3]), r[0], r[2]))
    return rows


def _score(sev):
    try:
        return float(sev.split("(")[1].rstrip(")"))
    except (IndexError, ValueError):
        return 0.0


def table(data):
    rows = findings(data)
    if not rows:
        return "no known vulnerabilities in the scanned dependencies"
    head = ("package", "version", "advisory", "severity", "fixed in")
    widths = [max(len(str(r[i])) for r in rows + [head]) for i in range(5)]
    lines = ["  ".join(str(c).ljust(w) for c, w in zip(r, widths)).rstrip() for r in [head] + rows]
    return "\n".join(lines)


def summary(data):
    rows = findings(data)
    packages = {(r[0], r[1]) for r in rows}
    if not rows:
        return "0 known vulnerabilities"
    counts = {}
    for r in rows:
        level = r[3].split(" ")[0]
        counts[level] = counts.get(level, 0) + 1
    detail = ", ".join(f"{counts[k]} {k}" for k in ("critical", "high", "medium", "low", "unknown") if k in counts)
    return f"{len(rows)} advisories in {len(packages)} packages ({detail})"


def last_line(directory):
    """The line tools/ci.sh prints. Never raises: a missing or unreadable report is 'not run'."""
    try:
        text = (Path(directory) / "summary.txt").read_text(encoding="utf-8").strip().splitlines()[0]
        stamp, _, rest = text.partition(" ")
        if not stamp or not rest:
            raise ValueError("unrecognised summary")
        return f"security report: {rest} (from {stamp})"
    except (OSError, ValueError, IndexError, UnicodeDecodeError):
        return "security report: not run (tools/security.sh)"


def main(argv):
    if len(argv) >= 2 and argv[1] == "last":
        print(last_line(argv[2] if len(argv) > 2 else DEFAULT_DIR))
        return 0
    if len(argv) == 3 and argv[1] in ("table", "summary"):
        with open(argv[2], encoding="utf-8") as fh:
            data = json.load(fh)
        print(table(data) if argv[1] == "table" else summary(data))
        return 0
    print(__doc__, file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv))
