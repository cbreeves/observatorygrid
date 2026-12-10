#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""Write the ticket board as a self-contained HTML kanban page.

Usage:
  board.py [-o FILE] [--watch SECONDS] [--open]

  -o FILE          output file (default: tickets/runs/board.html, which is gitignored)
  --watch SECONDS  rewrite the page every SECONDS seconds until interrupted; the page reloads
                   itself at the same interval, so an open browser tab stays current
  --open           open the page in the default browser (xdg-open)

Statuses come from tickets.py, so runner state (in-progress, needs-attention) overrides the status in
the ticket file exactly as in `tickets.py status`. Done, blocked and needs-attention cards show the
ticket's runtime: the summed length of its agent, merge-resolution and CI runs, measured from each log
file's name (its start time) to its last write. Waiting between runs isn't counted. The page has no
external resources and works offline.
"""
from __future__ import annotations

import argparse
import datetime
import html
import re
import subprocess
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import tickets as tk  # noqa: E402

# (key, heading); "waiting" and "ready" split the todo status.
COLUMNS = [
    ("waiting", "Waiting"),
    ("ready", "Ready"),
    ("in-progress", "In progress"),
    ("needs-attention", "Needs attention"),
    ("blocked", "Blocked"),
    ("done", "Done"),
]
ICON = {"waiting": "·", "ready": "○", "in-progress": "▶", "needs-attention": "!", "blocked": "✖",
        "done": "✔"}

CSS = """
:root { --bg:#1e1e1e; --panel:#262626; --card:#2f2f2f; --line:#3a3a3a; --text:#d8d8d8; --dim:#9a9a9a;
        --waiting:#8a8a8a; --ready:#6fa8dc; --in-progress:#e0b050; --needs-attention:#e07b39;
        --blocked:#d9534f; --done:#5cb85c; }
* { box-sizing: border-box; }
body { margin:0; background:var(--bg); color:var(--text);
       font:13px/1.4 system-ui, "Segoe UI", "Noto Sans", sans-serif; }
header { display:flex; gap:16px; align-items:baseline; flex-wrap:wrap; padding:12px 16px;
         border-bottom:1px solid var(--line); }
header h1 { font-size:16px; margin:0; font-weight:600; }
header .meta { color:var(--dim); }
header .counts span { margin-right:12px; white-space:nowrap; }
header label { margin-left:auto; color:var(--dim); }
select { background:var(--card); color:var(--text); border:1px solid var(--line); border-radius:4px;
         padding:2px 6px; }
.board { display:grid; grid-template-columns:repeat(6, minmax(200px, 1fr)); gap:10px; padding:12px;
         align-items:start; }
.col { background:var(--panel); border-radius:6px; border-top:3px solid var(--c); min-width:0; }
.col h2 { font-size:13px; margin:0; padding:8px 10px; display:flex; justify-content:space-between;
          font-weight:600; }
.col h2 .n { color:var(--dim); font-weight:400; }
.cards { padding:0 8px 8px; display:flex; flex-direction:column; gap:6px; }
.card { background:var(--card); border-radius:4px; padding:7px 9px; border-left:3px solid var(--c); }
.card .top { display:flex; gap:6px; align-items:baseline; }
.card .id { font-weight:600; font-variant-numeric:tabular-nums; }
.card .title { margin:2px 0 4px; }
.tags { display:flex; flex-wrap:wrap; gap:4px; }
.tag { font-size:11px; padding:0 5px; border-radius:3px; background:#3a3a3a; color:var(--dim);
       white-space:nowrap; }
.tag.human { background:#5a4a1e; color:#f0d890; }
.tag.opus { background:#3b2f4f; color:#cbb6ef; }
.deps { margin-top:4px; font-size:11px; color:var(--dim); }
.dep { white-space:nowrap; margin-right:6px; }
.dep.done { color:var(--done); }
.dep.missing { color:var(--blocked); }
.note { margin-top:4px; font-size:11px; color:var(--needs-attention); overflow-wrap:anywhere; }
.since { margin-top:4px; font-size:11px; color:var(--in-progress); }
.ran { margin-top:4px; font-size:11px; color:var(--dim); }
.col.done .card { opacity:.75; }
.empty { color:var(--dim); font-style:italic; padding:4px 2px; }
@media (max-width: 1100px) { .board { grid-template-columns:repeat(3, minmax(200px, 1fr)); } }
"""

# Milestone filter; no network access, no framework.
JS = """
const sel = document.getElementById('ms');
function apply() {
  const v = sel.value;
  localStorage.setItem('observatorygrid-board-ms', v);
  document.querySelectorAll('.col').forEach(col => {
    let n = 0;
    col.querySelectorAll('.card').forEach(c => {
      const show = !v || c.dataset.ms === v;
      c.hidden = !show;
      if (show) n++;
    });
    col.querySelector('.n').textContent = n;
  });
}
sel.value = localStorage.getItem('observatorygrid-board-ms') || '';
if (sel.selectedIndex < 0) sel.value = '';
sel.addEventListener('change', apply);
apply();
"""


def column_of(t: dict, ready: bool) -> str:
    st = t["status"]
    if st == "todo":
        return "ready" if ready else "waiting"
    return st if st in ICON else "blocked"


def duration(secs: int) -> str:
    h, m = divmod(max(secs, 0) // 60, 60)
    return f"{h}h {m:02d}m" if h else f"{m}m"


def elapsed(started: str | None, now: datetime.datetime) -> str:
    if not started:
        return ""
    try:
        return duration(int((now - datetime.datetime.fromisoformat(started)).total_seconds()))
    except ValueError:
        return ""


# Run logs are named <YYYYmmdd-HHMMSS><suffix> by tickets.new_log: agent sessions *.jsonl, conflict
# resolutions *-merge.jsonl, merge CI runs *-ci.log.
LOG_NAME = re.compile(r"^(\d{8}-\d{6})(-merge)?\.jsonl$|^(\d{8}-\d{6})-ci\.log$")


def runtime(run_dir: Path) -> tuple[int, int]:
    """(total seconds of all runs, number of agent sessions) from a ticket's run logs."""
    total = sessions = 0
    if not run_dir.is_dir():
        return 0, 0
    for f in run_dir.iterdir():
        m = LOG_NAME.match(f.name)
        if not m:
            continue
        stamp = m.group(1) or m.group(3)
        try:
            start = datetime.datetime.strptime(stamp, "%Y%m%d-%H%M%S")
            end = datetime.datetime.fromtimestamp(f.stat().st_mtime)
        except (ValueError, OSError):
            continue
        total += max(int((end - start).total_seconds()), 0)
        if m.group(1) and not m.group(2):
            sessions += 1
    return total, sessions


def render(ts: dict, ready_ids: set[str], states: dict[str, dict], generated: datetime.datetime,
           refresh: int | None = None, runtimes: dict[str, tuple[int, int]] | None = None) -> str:
    """The whole page. ts: tickets from tickets.load(); states: runner state.json per ticket id;
    runtimes: (seconds, sessions) per ticket id, from runtime()."""
    e = html.escape
    cols: dict[str, list[str]] = {k: [] for k, _ in COLUMNS}
    milestones: list[str] = []
    for tid, t in ts.items():
        ms = t.get("milestone", "")
        if ms and ms not in milestones:
            milestones.append(ms)
        col = column_of(t, tid in ready_ids)
        tags = [f'<span class="tag">{e(t.get("size", "?"))}</span>']
        if t.get("model"):
            tags.append(f'<span class="tag {e(t["model"])}">{e(t["model"])}</span>')
        if t.get("human_input", "none") == "required":
            tags.append('<span class="tag human">human</span>')
        if ms:
            tags.append(f'<span class="tag">{e(ms.split(" ", 1)[0])}</span>')
        deps = []
        for d in t["depends"]:
            dst = ts[d]["status"] if d in ts else "missing"
            mark = "✔" if dst == "done" else ("?" if dst == "missing" else "·")
            cls = "done" if dst == "done" else ("missing" if dst == "missing" else "")
            deps.append(f'<span class="dep {cls}" title="{e(dst)}">{mark}&#8239;{e(d)}</span>')
        extra = ""
        if deps:
            extra += f'<div class="deps">needs {"".join(deps)}</div>'
        st = states.get(tid) or {}
        if col == "in-progress":
            since = elapsed(st.get("started"), generated)
            if since:
                extra += f'<div class="since">running {e(since)}</div>'
        elif col in ("done", "blocked", "needs-attention"):
            secs, sessions = (runtimes or {}).get(tid, (0, 0))
            if secs:
                runs = f" · {sessions} runs" if sessions > 1 else ""
                extra += f'<div class="ran">ran {e(duration(secs))}{runs}</div>'
        if t.get("note"):
            extra += f'<div class="note">{e(tk.short(t["note"], 220))}</div>'
        cols[col].append(
            f'<div class="card" data-ms="{e(ms)}" style="--c:var(--{col})">'
            f'<div class="top"><span aria-hidden="true">{ICON[col]}</span>'
            f'<span class="id">{e(tid)}</span></div>'
            f'<div class="title">{e(t.get("title", ""))}</div>'
            f'<div class="tags">{"".join(tags)}</div>{extra}</div>')

    counts = " ".join(f'<span style="color:var(--{k})">{ICON[k]} {e(name)}: {len(cols[k])}</span>'
                      for k, name in COLUMNS)
    options = '<option value="">All milestones</option>' + "".join(
        f'<option value="{e(m)}">{e(m)}</option>' for m in milestones)
    columns = "".join(
        f'<section class="col {k}" style="--c:var(--{k})"><h2>{e(name)} <span class="n">{len(cols[k])}</span></h2>'
        f'<div class="cards">{"".join(cols[k]) or "<div class=empty>none</div>"}</div></section>'
        for k, name in COLUMNS)
    meta_refresh = f'<meta http-equiv="refresh" content="{int(refresh)}">' if refresh else ""
    return f"""<!DOCTYPE html>
<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- Generated by tools/tickets/board.py; do not edit. -->
<html lang="en"><head><meta charset="utf-8">{meta_refresh}
<title>ObservatoryGrid tickets</title><style>{CSS}</style></head>
<body><header><h1>ObservatoryGrid tickets</h1>
<span class="meta">{len(ts)} tickets · updated {e(generated.strftime("%Y-%m-%d %H:%M:%S"))}</span>
<span class="counts">{counts}</span>
<label>Milestone <select id="ms">{options}</select></label></header>
<main class="board">{columns}</main>
<script>{JS}</script></body></html>
"""


def write_board(out: Path, refresh: int | None) -> None:
    ts = tk.load()
    ready = {tid for tid, t in ts.items() if tk.is_ready(t, ts)}
    states = {tid: tk.read_state(tid) or {} for tid in ts}
    runtimes = {tid: runtime(tk.RUNS / tid) for tid in ts}
    page = render(ts, ready, states, datetime.datetime.now().replace(microsecond=0), refresh, runtimes)
    out.parent.mkdir(parents=True, exist_ok=True)
    tmp = out.with_name(out.name + ".tmp")
    tmp.write_text(page, encoding="utf-8")
    tmp.replace(out)  # atomic, so a reloading browser never sees half a page


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__.split("\n", 1)[0])
    p.add_argument("-o", "--output", type=Path, default=tk.RUNS / "board.html")
    p.add_argument("--watch", type=int, metavar="SECONDS", help="rewrite every SECONDS seconds")
    p.add_argument("--open", action="store_true", help="open the page with xdg-open")
    a = p.parse_args()
    out = a.output.resolve()
    write_board(out, a.watch)
    print(f"wrote {out}")
    if a.open:
        subprocess.Popen(["xdg-open", str(out)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    if a.watch:
        try:
            while True:
                time.sleep(max(a.watch, 1))
                try:
                    write_board(out, a.watch)
                except Exception as e:  # keep watching; the last good page stays in place
                    print(f"{datetime.datetime.now():%H:%M:%S} board not updated: {e!r}", file=sys.stderr)
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
