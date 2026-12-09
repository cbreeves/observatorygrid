# SPDX-License-Identifier: Apache-2.0
"""tools/osv_report.py and the tools/ci.sh hook of tools/security.sh (T-054): the summary line when a
report exists and when it doesn't, the table, and that ci.sh's status never depends on the report."""
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "tools"))
import osv_report as r  # noqa: E402

PKG = {"name": "left-pad", "version": "1.0.0", "ecosystem": "npm"}
DATA = {"results": [{"source": {"path": "api/package-lock.json"}, "packages": [
    {"package": PKG,
     "groups": [{"ids": ["GHSA-aaaa", "CVE-1"], "max_severity": "9.8"}, {"ids": ["GHSA-bbbb"], "max_severity": "5.0"}],
     "vulnerabilities": [
         {"id": "GHSA-aaaa", "affected": [{"package": PKG, "ranges": [{"events": [{"introduced": "0"}, {"fixed": "1.0.1"}]}]}]},
         {"id": "GHSA-bbbb", "affected": []}]}]}]}


def run_last(directory):
    return subprocess.run([sys.executable, "-I", "-B", str(ROOT / "tools" / "osv_report.py"), "last", str(directory)],
                          capture_output=True, text=True)


class Summary(unittest.TestCase):
    def test_summary_and_table(self):
        self.assertEqual(r.summary(DATA), "2 advisories in 1 packages (1 critical, 1 medium)")
        t = r.table(DATA).splitlines()
        self.assertEqual(t[0].split(), ["package", "version", "advisory", "severity", "fixed", "in"])
        self.assertIn("critical (9.8)", t[1])
        self.assertIn("1.0.1", t[1])
        self.assertIn("none known", t[2])

    def test_clean(self):
        self.assertEqual(r.summary({"results": []}), "0 known vulnerabilities")

    def test_same_package_in_two_lockfiles_listed_once(self):
        both = {"results": DATA["results"] * 2}
        self.assertEqual(len(r.findings(both)), 2)


class LastLine(unittest.TestCase):
    def test_report_exists(self):
        with tempfile.TemporaryDirectory() as d:
            (Path(d) / "summary.txt").write_text("2026-12-09T22:00Z 2 advisories in 1 packages (1 high)\n")
            p = run_last(d)
        self.assertEqual(p.returncode, 0)
        self.assertEqual(p.stdout.strip(),
                         "security report: 2 advisories in 1 packages (1 high) (from 2026-12-09T22:00Z)")

    def test_no_report(self):
        with tempfile.TemporaryDirectory() as d:
            p = run_last(d)
        self.assertEqual((p.returncode, p.stdout.strip()), (0, "security report: not run (tools/security.sh)"))

    def test_garbage_report_is_not_an_error(self):
        for content in (b"", b"\xff\xfe\x00", b"onlyonetoken"):
            with tempfile.TemporaryDirectory() as d:
                (Path(d) / "summary.txt").write_bytes(content)
                p = run_last(d)
            self.assertEqual(p.returncode, 0, content)
            self.assertEqual(p.stdout.strip(), "security report: not run (tools/security.sh)")


class CiDoesNotDependOnReport(unittest.TestCase):
    def test_ci_hook_is_last_informational_and_never_fails(self):
        lines = (ROOT / "tools" / "ci.sh").read_text().splitlines()
        i = lines.index('echo "CI OK"')
        tail = [l for l in lines[i + 1:] if l.strip() and not l.lstrip().startswith("#")]
        self.assertEqual(len(tail), 1)
        self.assertTrue(tail[0].endswith("osv_report.py last || true"), tail[0])
        # the scan itself is never run from ci.sh
        code = [l for l in lines if not l.lstrip().startswith("#")]
        self.assertFalse([l for l in code if "tools/security.sh" in l or "osv-scanner" in l])

    def test_security_sh_exit_policy(self):
        text = (ROOT / "tools" / "security.sh").read_text()
        self.assertIn('[ "$rc" -ne 0 ] && [ "$rc" -ne 1 ]', text)  # exit 1 (findings) is not a failure


if __name__ == "__main__":
    unittest.main()
