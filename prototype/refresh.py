#!/usr/bin/env python3
"""Rebuild both prototype pages from the read-only sources. Native equivalent of run.sh.

    python3 refresh.py            # export, derive, build and inject both pages
    python3 refresh.py --verify   # ...then headless-check both pages (needs Node 22+ and Chrome)

serve.py imports this module for the pages' Refresh button.
"""
import argparse
import hashlib
import os
import shutil
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

BASE = Path(__file__).resolve().parent
LWC = BASE / "lightweight-charts.standalone.production.js"
LWC_URL = "https://unpkg.com/lightweight-charts@4.2.3/dist/lightweight-charts.standalone.production.js"
LWC_SHA256 = "c7dda807d662a95b3d257119ed315cec669e3bdf5aaece75c480a39307f23540"
SCRIPTS = [
    "export_constellation_data.py",
    "export_chart_data.py",
    "export_derived.py",
    "build.py",
]
CHECKS = [
    ("constellation-chart.html", "steps_chart.mjs", "shots/chart"),
    ("constellation-chart.html", "steps_diag_chart.mjs", "shots/diag"),
    ("constellation-review.html", "steps_review.mjs", "shots/review"),
    ("constellation-review.html", "steps_daytime.mjs", "shots/daytime"),
    ("constellation-review.html", "steps_naps.mjs", "shots/naps"),
    ("constellation-review.html", "steps_boundary.mjs", "shots/boundary"),
    ("constellation-review.html", "steps_temp_display.mjs", "shots/temp-review"),
    ("constellation-chart.html", "steps_temp_display.mjs", "shots/temp-chart"),
    ("constellation-review.html", "steps_tooltips_review.mjs", "shots/tt-review"),
]


class RefreshError(RuntimeError):
    def __init__(self, step, detail):
        super().__init__(f"{step}: {detail}")
        self.step = step
        self.detail = detail


def _child_env():
    env = dict(os.environ)
    # Child output goes to a pipe; without this a Windows console code page breaks on "→" and "σ".
    env["PYTHONIOENCODING"] = "utf-8"
    env["PYTHONUTF8"] = "1"
    return env


def _run(step, cmd, log):
    p = subprocess.run(cmd, cwd=BASE, env=_child_env(), capture_output=True,
                       text=True, encoding="utf-8", errors="replace")
    for line in (p.stdout + p.stderr).splitlines():
        if line.strip():
            log("  " + line)
    if p.returncode:
        raise RefreshError(step, f"exit {p.returncode}")


def ensure_lwc(log=print):
    """Download Lightweight Charts once and check it against the pinned SHA-256."""
    if not LWC.exists():
        log("  fetching " + LWC_URL)
        tmp = LWC.with_suffix(".part")
        with urllib.request.urlopen(LWC_URL, timeout=60) as r, open(tmp, "wb") as f:
            shutil.copyfileobj(r, f)
        tmp.replace(LWC)
    digest = hashlib.sha256(LWC.read_bytes()).hexdigest()
    if digest != LWC_SHA256:
        raise RefreshError("lightweight-charts", f"sha256 mismatch ({digest[:12]}...); delete the file to re-fetch")


def plan(verify=False):
    """Ordered (name, fn(log)) steps."""
    steps = [("lightweight-charts", ensure_lwc)]
    for s in SCRIPTS:
        steps.append((s.removesuffix(".py"), lambda log, s=s: _run(s, [sys.executable, s], log)))
    if verify:
        node = shutil.which("node")
        for html, spec, prefix in CHECKS:
            def check(log, html=html, spec=spec, prefix=prefix):
                if not node:
                    raise RefreshError("verify", "node not found on PATH")
                (BASE / "shots").mkdir(exist_ok=True)
                _run("verify " + html, [node, "verify_page.mjs", (BASE / html).as_posix(), spec, prefix], log)
            steps.append(("verify " + html.removesuffix(".html"), check))
    return steps


def refresh(verify=False, log=print, on_step=None):
    """Run every step; raises RefreshError on the first failure. on_step(index, total, name) reports progress."""
    steps = plan(verify)
    t0 = time.monotonic()
    for i, (name, fn) in enumerate(steps, 1):
        if on_step:
            on_step(i, len(steps), name)
        log(f"[{i}/{len(steps)}] {name}")
        fn(log)
    log(f"done in {time.monotonic() - t0:.0f}s")


def main():
    ap = argparse.ArgumentParser(description="Rebuild the Constellation prototype pages.")
    ap.add_argument("--verify", action="store_true", help="headless-check both pages after building")
    args = ap.parse_args()
    try:
        refresh(verify=args.verify, log=lambda s: print(s, flush=True))
    except RefreshError as e:
        print(f"FAILED at {e.step}: {e.detail}", file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
