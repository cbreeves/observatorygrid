# SPDX-License-Identifier: Apache-2.0
"""Tests for tools/tickets/board.py (run: python3 -m unittest discover tests/python)."""
import datetime
import os
import re
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "tools" / "tickets"))
import board  # noqa: E402

NOW = datetime.datetime(2026, 12, 7, 13, 0, 0)


def ticket(tid, status, depends=(), **kw):
    return {"id": tid, "title": f"Title of {tid}", "status": status, "depends": list(depends),
            "size": "M", "milestone": "M1 Accounts", **kw}


def column_cards(page, key):
    """Ticket ids shown in one column, in order."""
    m = re.search(rf'<section class="col {re.escape(key)}".*?</section>', page, re.S)
    return re.findall(r'<span class="id">([^<]+)</span>', m.group(0)) if m else None


class BoardTest(unittest.TestCase):
    def setUp(self):
        self.ts = {
            "T-001": ticket("T-001", "done"),
            "T-002": ticket("T-002", "todo", ["T-001"]),
            "T-003": ticket("T-003", "todo", ["T-004"]),
            "T-004": ticket("T-004", "in-progress", model="opus"),
            "T-005": ticket("T-005", "needs-attention", note="CI failed <after> merge"),
            "T-006": ticket("T-006", "blocked", human_input="required", milestone="M2 Marketplace"),
            "T-007": ticket("T-007", "todo", ["T-999"]),
        }
        self.states = {"T-004": {"status": "in-progress", "started": "2026-12-07T11:45:00"}}
        self.page = board.render(self.ts, {"T-002"}, self.states, NOW)

    def test_each_ticket_lands_in_its_column(self):
        self.assertEqual(column_cards(self.page, "done"), ["T-001"])
        self.assertEqual(column_cards(self.page, "ready"), ["T-002"])
        self.assertEqual(column_cards(self.page, "waiting"), ["T-003", "T-007"])
        self.assertEqual(column_cards(self.page, "in-progress"), ["T-004"])
        self.assertEqual(column_cards(self.page, "needs-attention"), ["T-005"])
        self.assertEqual(column_cards(self.page, "blocked"), ["T-006"])

    def test_unknown_status_is_shown_not_dropped(self):
        ts = {"T-010": ticket("T-010", "someday")}
        self.assertEqual(column_cards(board.render(ts, set(), {}, NOW), "blocked"), ["T-010"])

    def test_text_is_escaped(self):
        self.assertIn("CI failed &lt;after&gt; merge", self.page)
        self.assertNotIn("<after>", self.page)

    def test_dependencies_show_their_status(self):
        self.assertIn('class="dep done" title="done">✔&#8239;T-001', self.page)
        self.assertIn('class="dep missing" title="missing">?&#8239;T-999', self.page)

    def test_running_time_tags_and_milestones(self):
        self.assertIn("running 1h 15m", self.page)
        self.assertIn('class="tag opus"', self.page)
        self.assertIn('class="tag human"', self.page)
        self.assertIn('<option value="M2 Marketplace">', self.page)

    def test_runtime_shown_for_finished_columns_only(self):
        rt = {"T-001": (3 * 3600 + 5 * 60, 1), "T-005": (42 * 60, 2), "T-006": (90, 1),
              "T-002": (600, 1)}
        page = board.render(self.ts, {"T-002"}, self.states, NOW, runtimes=rt)
        self.assertIn('<div class="ran">ran 3h 05m</div>', page)
        self.assertIn('<div class="ran">ran 42m · 2 runs</div>', page)
        self.assertIn('<div class="ran">ran 1m</div>', page)
        self.assertEqual(page.count('class="ran"'), 3)  # not on the ready T-002
        self.assertNotIn('class="ran"', self.page)  # no runtimes given: nothing shown

    def test_runtime_sums_sessions_merges_and_ci_from_log_names(self):
        with tempfile.TemporaryDirectory() as d:
            d = Path(d)

            def log(name, minutes):
                f = d / name
                f.write_text("")
                start = datetime.datetime.strptime(name[:15], "%Y%m%d-%H%M%S")
                end = (start + datetime.timedelta(minutes=minutes)).timestamp()
                os.utime(f, (end, end))

            log("20261209-100000.jsonl", 30)        # agent session
            log("20261209-103000-ci.log", 5)        # merge CI
            log("20261209-110000-merge.jsonl", 10)  # conflict resolution
            log("20261209-120000.jsonl", 15)        # second session (resumed after blocked)
            (d / "runner.out").write_text("ignored")
            (d / "state.json").write_text("{}")
            self.assertEqual(board.runtime(d), (60 * 60, 2))
        self.assertEqual(board.runtime(Path("/nonexistent/runs/T-000")), (0, 0))

    def test_refresh_only_when_asked(self):
        self.assertNotIn('http-equiv="refresh"', self.page)
        self.assertIn('content="30"', board.render(self.ts, set(), {}, NOW, refresh=30))

    def test_page_is_self_contained(self):
        self.assertNotRegex(self.page, r'(src|href)="(https?:)?//')
        self.assertTrue(self.page.startswith("<!DOCTYPE html>"))


if __name__ == "__main__":
    unittest.main()
