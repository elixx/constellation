#!/usr/bin/env python3
"""Headless checks of the pages served by the API. Needs the store, Node 22+ and Chrome.

    .venv/Scripts/python.exe prototype/verify_served.py                               # in-process API
    .venv/Scripts/python.exe prototype/verify_served.py --base http://127.0.0.1:8765  # a running server

Starts the API in this process on a free loopback port (or uses --base), runs verify_page.mjs against
the served review and chart pages, and exits non-zero when a check fails or a page logs an error. The
static pages have their own checks (refresh.py --verify).
"""
import argparse
import re
import shutil
import socket
import subprocess
import sys
import threading
import time
from pathlib import Path

BASE = Path(__file__).resolve().parent
sys.path.insert(0, str(BASE.parent))

import uvicorn  # noqa: E402

from api.app import create_app  # noqa: E402

CHECKS = [
    ("constellation-review.html", "steps_served_review.mjs", "shots/served-review"),
    ("constellation-chart.html", "steps_served_chart.mjs", "shots/served-chart"),
]


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def main():
    ap = argparse.ArgumentParser(description="Headless checks of the served pages.")
    ap.add_argument("--base", help="check a running server, e.g. http://127.0.0.1:8765")
    args = ap.parse_args()
    node = shutil.which("node")
    if not node:
        print("node not found on PATH")
        return 2
    server = None
    base = (args.base or "").rstrip("/")
    if not base:
        port = free_port()
        server = uvicorn.Server(uvicorn.Config(create_app(), host="127.0.0.1", port=port, log_level="warning"))
        threading.Thread(target=server.run, daemon=True).start()
        for _ in range(100):
            if server.started:
                break
            time.sleep(0.1)
        if not server.started:
            print("API did not start")
            return 2
        base = f"http://127.0.0.1:{port}"
    (BASE / "shots").mkdir(exist_ok=True)
    failed = 0
    for page, steps, prefix in CHECKS:
        url = f"{base}/{page}"
        print(f"== {url}", flush=True)
        p = subprocess.run([node, "verify_page.mjs", url, steps, prefix], cwd=BASE, capture_output=True,
                           text=True, encoding="utf-8", errors="replace")
        out = p.stdout + p.stderr
        print(out, flush=True)
        m = re.search(r"--- page errors: (\d+)", out)
        if p.returncode or not m or int(m.group(1)):
            failed += 1
    if server:
        server.should_exit = True
    print("served checks:", "FAILED" if failed else "OK")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
